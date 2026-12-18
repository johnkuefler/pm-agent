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
function zoomScreens({server,sessions,sessionTokens,safe,now=Date.now,env=process.env,logger=console}){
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
      const share={person,start:at,latest:-Infinity,put,valid,stop,visibility:'connecting'};
      active=session.sharedWindow=share;
      let denied,again=0,decoded=false,recovering=false;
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
        if(signal.aborted)return;
        if(session.sharedWindow===share)delete session.sharedWindow;
        if(active===share)active=null;
        if(shown && session.screenSink===sink)sink.reset();
        controller.abort();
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
            const timeout=setTimeout(()=>{if(!decoded && !signal.aborted){log('decoder timeout');stop();}},20000);
            timeout.unref();
            signal.addEventListener('abort',()=>clearTimeout(timeout),{once:true});
            decode=shareDecoder({signal,frame:present,failed(){log('decoder failed');stop();}});
          }
          return decode(bytes);
        }
        if(bytes.length<33 || bytes.readBigUInt64BE()!==0x89504e470d0a1a0an ||
          bytes.toString('ascii',12,16)!=='IHDR' || bytes.readUInt32BE(16)>1280 || bytes.readUInt32BE(20)>900)return stop();
        present(bytes);
      }
      async function present(bytes){
        if(!valid())return stop();
        decoded=true;
        if(busy || !session.screenSink?.ready() || now()<again)return;
        if(format===HD && now()-lastSample<450)return;
        lastSample=now();
        sink=session.screenSink;
        busy=true;
        try{
          const digest=createHash('sha256').update(bytes).digest('hex');
          if(denied===digest)return;
          share.check=sink.check;share.rated=sink.rated;
          if(previous===digest && !share.review && share.goal===share.evaluated && share.check?.()===share.compared)return;
          share.inspecting=true;
          let view;
          try{view=await safe(bytes,signal,share);}
          catch(error){
            // A slow inspection is not a denial. Wait for a fresh signed
            // frame, keeping every unreviewed pixel out of the video peer.
            if(recovering || error.name!=='TimeoutError' || !valid())throw error;
            recovering=true;previous=undefined;
            if(share.view)share.earlier=[...(share.earlier||[]),share.view].slice(-4);
            delete share.view;
            delete share.pending;
            delete share.review;
            delete share.draft;
            share.visibility='refreshing';
            sink.refreshing?.();
            log('inspection timeout, awaiting fresh frame');
            return;
          }
          if(!valid())return stop();
          if(!view){
            if(shown){sink.blocked?.();return stop('blocked');}
            // A share picker or private tab often appears before the
            // intended window. Never publish it or retry the same picture.
            share.visibility='privacy check';
            if(!denied){log('first view hidden');sink.blocked?.(true);}
            denied=digest;again=now()+1800;
            return;
          }
          const approved=view.crop||bytes;
          if(!await sink.publish(approved,signal)||!valid())return stop('publish');
          if(recovering || !!view.crop!==!!share.partial){
            recovering=false;
            share.partial=!!view.crop;
            sink.partial?.(share.partial);
            log(share.partial?'partial view':'full view');
          }
          if(!shown){
            const size=format===HD?await require('@napi-rs/canvas').loadImage(approved):null;
            if(!valid())return stop();
            log(size?'visible '+size.width+'x'+size.height:'visible');
          }
          share.visibility=share.partial?'partial':'visible';
          shown=true;previous=digest;share.inspecting=false;share.evaluated=view.goal;share.compared=view.check;
          sink.observe?.(view,share);
        }catch(error){
          if(!signal.aborted)log(error.name==='TimeoutError'?'inspection timeout':error.retry?'upstream unavailable':'processing failed');
          stop();
        }finally{busy=false;}
      }
    });
  }
  server.on('upgrade',upgrade);
  return {close(){server.off('upgrade',upgrade);for(const ws of wss.clients)ws.terminate();wss.close();}};
}
module.exports={subscription,zoomScreens};
