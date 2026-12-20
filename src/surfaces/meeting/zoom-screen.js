'use strict';

const {createHash}=require('node:crypto');
const {WebSocketServer}=require('ws');
const {verifyRecallWebhookRequest}=require('./recall-verification');
const ON='participant_events.screenshare_on', OFF='participant_events.screenshare_off';
const FRAME='video_separate_png.data';
const HD='video_separate_h264.data';
const {shareDecoder}=require('./share-decoder');
const key=token=>createHash('sha256').update('zoom-screen/'+token).digest('hex');

function subscription(host,token,url,env=process.env){
  if(!token || !host || !env.RECALL_WORKSPACE_VERIFICATION_SECRET?.startsWith('whsec_') ||
    env.NORA_ZOOM_SCREEN==='0')return;
  try{
    const u=new URL(url);
    if(u.protocol!=='https:' || !/(^|\.)zoom\.(us|com)$/i.test(u.hostname))return;
  }catch{return;}
  const format=env.NORA_ZOOM_SCREEN==='png'?FRAME:HD;
  return {
    video:{video_mixed_layout:'gallery_view_v2',[format.split('.')[0]]:{}},
    endpoint:{type:'websocket',url:'wss://'+host+'/ws/zoom-screen/'+key(token)+'/',events:[ON,OFF,format]}
  };
}

// Recall authenticates the upgrade, not each frame. Bind the socket to one
// launch without putting the usable avatar token into the endpoint URL.
function zoomScreens({server,sessions,sessionTokens,describe,now=Date.now,env=process.env,logger=console}){
  const wss=new WebSocketServer({noServer:true,maxPayload:1600000,perMessageDeflate:false});
  const used=new Set();
  function upgrade(req,socket,head){
    if(!req.url?.startsWith('/ws/zoom-screen/'))return;
    const id=req.headers['webhook-id']||req.headers['svix-id'];
    const match=/^\/ws\/zoom-screen\/([a-f0-9]{64})\/$/.exec(req.url);
    if(!match||!id||used.has(id)||env.NORA_ZOOM_SCREEN==='0')return socket.destroy();
    try{
      verifyRecallWebhookRequest({headers:req.headers,rawBody:'',now:new Date(now()),
        secrets:[env.RECALL_WORKSPACE_VERIFICATION_SECRET]});
    }catch{return socket.destroy();}
    const token=Object.keys(sessionTokens).find(t=>key(t)===match[1]);
    const bot=token&&sessionTokens[token]?.bot_id;
    if(!bot)return socket.destroy();
    used.add(id);
    setTimeout(()=>used.delete(id),610000).unref();
    wss.handleUpgrade(req,socket,head,ws=>connect(ws,bot,token));
  }
  function connect(ws,bot,token){
    const log=s=>logger.info?.('Zoom share '+s+' for bot '+bot);
    let active,recording,alive=true;
    const tick=setInterval(()=>{
      if(sessionTokens[token]?.bot_id!==bot){active?.stop();return ws.terminate();}
      if(active && !active.valid())active.stop('expired');
    },500);
    const ping=setInterval(()=>{if(!alive)return ws.terminate();alive=false;ws.ping();},20000);
    ws.on('pong',()=>{alive=true;});
    ws.on('error',()=>ws.terminate());
    ws.once('close',()=>{clearInterval(tick);clearInterval(ping);active?.stop();});
    log('connected');
    ws.on('message',raw=>{
      let msg;
      try{msg=JSON.parse(raw);}catch{return ws.terminate();}
      const {event,data}=msg||{},frame=data?.data;
      // Recall also sends cameras. Discard their envelopes before base64
      // decoding, caching, logging, or running either model.
      const video=event===FRAME || event===HD;
      if(video && frame?.type!=='screenshare')return;
      if(!video && event!==ON && event!==OFF)return;
      if(data?.bot?.id!==bot || !data.recording?.id || (recording && recording!==data.recording.id))
        return ws.terminate();
      recording=data.recording.id;
      const session=sessions[bot], person=String(frame?.participant?.id);
      const at=Date.parse(frame?.timestamp?.absolute);
      if(!session || !Number.isFinite(at) || !/^\d+$/.test(person)){
        if(!video || !session)active?.stop('invalid event');
        return;
      }
      if(video){
        if(active && active.person===person && at>=active.start && at>=active.latest && Math.abs(now()-at)<6000)
          active.put(frame.buffer,at,event);
        return;
      }
      if(at<=(session.zoomScreenAt??-Infinity))return;
      session.zoomScreenAt=at;
      if(event===OFF){if(active?.person===person)active.stop('off');return;}
      active?.stop();
      const audience=session.discussionAudience, member=session.voiceRoster?.get(person);
      if(session.sharedWindow || session.muted!==false || !member?.admittedAt || !member.present ||
         member.recording!==recording || audience?.recording!==recording || at<member.admittedAt ||
         Math.abs(now()-at)>15000){log('unavailable');return;}
      const controller=new AbortController(),{signal}=controller;
      let busy=false,previous,last=now(),sink,shown=false,decode,format,lastSample=-Infinity;
      const share={person,start:at,latest:-Infinity,put,valid,stop,visibility:'connecting',
        get awaitingSink(){return !sink;}};
      active=session.sharedWindow=share;
      let decoded=false,describing=false,latest;
      if(session.screenSink?.ready())session.screenSink.starting?.();
      log('started');
      function valid(){
        const p=session.voiceRoster?.get(person);
        // A newly negotiated Zoom stream may not produce a keyframe for
        // several seconds. There is no stale picture during that wait.
        return !signal.aborted && now()-last<(format===FRAME||shown?6500:22000) && sessions[bot]===session && session.sharedWindow===share &&
          session.muted===false && sessionTokens[token]?.bot_id===bot && session.discussionAudience===audience &&
          p?.present && p.admittedAt===member.admittedAt && p.recording===recording &&
          (!sink || (session.screenSink===sink && sink.ready()));
      }
      function stop(reason){
        if(signal.aborted || active!==share)return;
        const finishAnswer=reason==='off' && shown && valid() && sink.finishSpeech;
        if(session.sharedWindow===share)delete session.sharedWindow;
        active=null;
        latest=null;
        if(!shown && session.discussionAudience===audience && session.screenSink?.ready() &&
            (reason==='off' || reason==='expired' || reason==='decoder timeout' || reason==='decoder failed' ||
              reason==='publish' && session.screenSink===sink))
          session.screenSink.unseen?.();
        // Stop frames and invalidate observations immediately. Only a normal
        // presenter stop may finish speech already playing on the video peer.
        const finish=()=>{
          if(shown && session.screenSink===sink)sink.reset();
          controller.abort();
        };
        if(finishAnswer)sink.finishSpeech(finish);
        else finish();
        log('stopped '+(reason||'revoked')+' '+(shown?'visible':format?'warming':'no frames'));
      }
      function put(buffer,time,event){
        if(!valid())return stop();
        if(!format)log('first frame after '+Math.round(now()-last)+'ms');
        if(format && format!==event)return stop();
        format=event;
        share.latest=time;
        last=now();
        if(typeof buffer!=='string'||buffer.length>1500000)return stop();
        const bytes=Buffer.from(buffer,'base64');
        if(event===HD){
          if(!decode){
            const timeout=setTimeout(()=>{if(!decoded && !signal.aborted)stop('decoder timeout');},20000);
            timeout.unref();
            signal.addEventListener('abort',()=>clearTimeout(timeout),{once:true});
            decode=shareDecoder({signal,frame:present,failed(){stop('decoder failed');}});
          }
          return decode(bytes);
        }
        if(bytes.length<33 || bytes.readBigUInt64BE()!==0x89504e470d0a1a0an ||
          bytes.toString('ascii',12,16)!=='IHDR' || bytes.readUInt32BE(16)>1280 || bytes.readUInt32BE(20)>900)return stop();
        present(bytes);
      }
      // The Zoom share is the presenter's choice of pixels. Coaching and
      // source comparisons are optional and must never stall live video.
      async function present(bytes){
        if(!valid())return stop();
        decoded=true;
        if(busy || !session.screenSink?.ready())return;
        if(format===HD && now()-lastSample<450)return;
        lastSample=now();
        const at=share.latest;
        sink=session.screenSink;
        const digest=createHash('sha256').update(bytes).digest('hex');
        const changed=previous!==digest;
        if(!changed && !share.review && share.goal===share.evaluated && sink.check?.()===share.compared)return;
        busy=true;
        try{
          if(changed){
            previous=digest;
            latest=null;
            // A proposed action or pending cue belongs to the old picture.
            if(share.view)share.previous=share.view;
            delete share.view;
            delete share.draft;
            delete share.pending;
            if(!await sink.publish(bytes,signal))return stop('publish');
            if(!shown){log('visible');sink.visible?.();}
            shown=true;
            if(!valid())return stop('revoked');
            share.visibility='visible';
          }
          if(!describe)return;
          share.check=sink.check;share.rated=sink.rated;
          share.inspecting=true;
          latest={bytes,digest,at};
          if(!describing)void describeLatest();
        }catch{stop('publish');}
        finally{busy=false;}
      }
      // Keep only the newest sample while the previous description runs.
      // Never attach delayed text to a new screen, presenter or audience.
      async function describeLatest(){
        describing=true;
        try{
          while(latest && valid()){
            const sample=latest;
            latest=null;
            const goal=share.goal,check=sink.check?.(),review=share.review;
            let result;
            try{result=await describe(sample.bytes,signal,share);}
            catch{if(!signal.aborted)log('description unavailable');}
            if(!valid())return;
            // A displayed page can still belong in the timeline after the
            // presenter moves on. Only the current page may trigger speech.
            // Carry the saved note into the next comparison even when video
            // updates faster than coaching. Publishing pixels never waits here.
            if(result?.note){
              await sink.record?.(share,sample.at,result.note);
              if(!valid())return;
            }
            if(previous!==sample.digest)continue;
            if(latest?.digest===sample.digest && goal===share.goal && check===sink.check?.() && review===share.review)latest=null;
            share.evaluated=goal;share.compared=check;
            share.inspecting=false;
            if(!result){
              delete share.pending;
              delete share.view;
              if(share.review===review)delete share.review;
              continue;
            }
            sink.observe?.(result,share);
            delete share.previous;
          }
        }catch{if(!signal.aborted)log('coaching unavailable');}
        finally{describing=false;share.inspecting=false;}
      }
    });
  }
  server.on('upgrade',upgrade);
  return {close(){server.off('upgrade',upgrade);for(const ws of wss.clients)ws.terminate();wss.close();}};
}
module.exports={subscription,zoomScreens};
