'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {once}=require('node:events');
const http=require('node:http');
const crypto=require('node:crypto');
const {WebSocket}=require('ws');
const {createCanvas}=require('@napi-rs/canvas');
const {zoomScreens,subscription}=require('../../src/surfaces/meeting/zoom-screen');
const {describeFrame,screenCheck}=require('../../src/surfaces/meeting/screen-share');
const secret=crypto.randomBytes(32),env={RECALL_WORKSPACE_VERIFICATION_SECRET:'whsec_'+secret.toString('base64')};
const url='https://us02web.zoom.us/j/123456789',token='private-launch';
const config=subscription('example.test',token,url,{...env,NORA_ZOOM_SCREEN:'png'});
const [on,off,frame]=config.endpoint.events;
const png=createCanvas(640,360).toBuffer('image/png');
const delay=()=>new Promise(r=>setTimeout(r,35));

test('only voice Zoom joins with signed events get a separate live stream',()=>{
  for(const other of ['https://zoom.us.example.com/j/123456789','https://meet.google.com','invalid',undefined])
    assert.equal(subscription('host',token,other,env),undefined);
  assert.equal(subscription('host',null,url,env),undefined);
  assert.equal(subscription('host',token,url,{}),undefined);
  assert.equal(subscription('host',token,url,{...env,NORA_ZOOM_SCREEN:'0'}),undefined);
  assert.deepEqual(config.video,{video_mixed_layout:'gallery_view_v2',video_separate_png:{}});
  assert.equal(config.endpoint.type,'websocket');
  const hd=subscription('host',token,url,env);
  assert.deepEqual(hd.video,{video_mixed_layout:'gallery_view_v2',video_separate_h264:{}});
  assert.equal(hd.endpoint.events[2],'video_separate_h264.data');
  assert.ok(!config.endpoint.url.includes(token));
});
async function fixture(t,check=()=>true){
  let now=Date.now(),reset=0;
  const inspected=[],published=[];
  const server=http.createServer(),sessionTokens={[token]:{bot_id:'b'}};
  const member={recording:'r',present:true,admittedAt:now-2000};
  const session={muted:false,voiceRoster:new Map([['7',member]]),discussionAudience:{recording:'r'},
    screenSink:{ready:()=>true,publish(bytes){published.push(bytes);return true;},reset(){reset++;}}};
  const sessions={b:session};
  const zoom=zoomScreens({server,sessions,sessionTokens,env,now:()=>now,logger:{info(){}},
    safe:async(bytes,signal)=>{inspected.push(bytes);return check(signal);}});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{zoom.close();server.close();});
  async function connect(id='id',key=secret){
    const ts=Math.floor(now/1000);
    const signature=crypto.createHmac('sha256',key).update(id+'.'+ts+'.').digest('base64');
    const ws=new WebSocket('ws://127.0.0.1:'+server.address().port+new URL(config.endpoint.url).pathname,
      {headers:{'webhook-id':id,'webhook-timestamp':String(ts),'webhook-signature':'v1,'+signature}});
    await once(ws,'open');return ws;
  }
  const ws=await connect();
  function send(event=frame,fields={},ids={}){
    const data={participant:{id:7},timestamp:{absolute:new Date(++now).toISOString()},
      type:'screenshare',buffer:png.toString('base64'),...fields};
    ws.send(JSON.stringify({event,data:{bot:{id:'b'},recording:{id:'r'},data,...ids}}));
  }
  return {connect,ws,session,member,sessionTokens,inspected,published,send,reset:()=>reset,advance:ms=>now+=ms};
}
test('reject forged sockets and replays, ignore cameras, unrelated shares, stale and duplicate frames',async t=>{
  const f=await fixture(t);
  await assert.rejects(f.connect('forged','bad'));
  await assert.rejects(f.connect());
  f.send();f.send(on);f.send(frame,{type:'webcam',buffer:'not-an-image'});
  f.send(frame,{participant:{id:8}});
  f.send(frame,{timestamp:{absolute:new Date(0).toISOString()}});
  await delay();assert.equal(f.inspected.length,0);
  f.send();await delay();f.send();await delay();
  assert.deepEqual(f.inspected,[png]);assert.deepEqual(f.published,[png]);
  f.send(off);f.send();await delay();
  assert.equal(f.reset(),1);assert.equal(f.session.sharedWindow,undefined);
  assert.equal(f.published.length,1);
});
test('slow first frame has a startup window but stop still revokes immediately',async t=>{
  const f=await fixture(t);
  f.send(on);await delay();f.advance(9500);f.send();await delay();
  assert.deepEqual(f.published,[png]);f.send(off);await delay();
  assert.equal(f.reset(),1);
  f.send(on);await delay();f.advance(24000);f.send();await delay();
  assert.equal(f.published.length,1);
});
test('muted, unadmitted and wrong-recording presenters cannot initiate capture',async t=>{
  const f=await fixture(t);
  f.session.muted=true;f.send(on);f.send();await delay();
  f.session.muted=false;f.member.present=false;f.send(on);f.send();await delay();
  f.member.present=true;f.member.recording='other';f.send(on);f.send();await delay();
  assert.equal(f.inspected.length,0);
});
test('stop, permission change, reconnect and audience changes discard in-flight inspections',async t=>{
  for(const retire of [f=>f.send(off),f=>f.session.muted=true,f=>f.session.discussionAudience={recording:'r'},
    f=>delete f.sessionTokens[token],f=>f.member.present=false,f=>f.ws.close(),f=>f.advance(8000),
    f=>f.send(frame,{},{bot:{id:'other'}}),f=>f.send(frame,{},{recording:{id:'other'}})]){
    const gate=Promise.withResolvers();
    const f=await fixture(t,()=>gate.promise);
    f.send(on);f.send();f.send();await delay();assert.equal(f.inspected.length,1);
    retire(f);await delay();gate.resolve(true);await delay();
    assert.equal(f.published.length,0);assert.equal(f.session.sharedWindow,undefined);
  }
});
test('a slow inspection retires the current view, then only publishes a newly checked frame',async t=>{
  let timeout=false;
  const f=await fixture(t,()=>{
    if(timeout)throw new DOMException('late','TimeoutError');
    return true;
  });
  const frameAt=w=>createCanvas(w,200).toBuffer('image/png');
  f.send(on);f.send();await delay();
  const share=f.session.sharedWindow;
  Object.assign(share,{view:'Step one',pending:{},draft:{},review:{}});
  timeout=true;
  f.send(frame,{buffer:frameAt(320).toString('base64')});await delay();
  assert.equal(f.session.sharedWindow,share);
  assert.deepEqual(share.earlier,['Step one']);
  for(const field of ['view','pending','draft','review'])assert.equal(share[field],undefined);
  assert.equal(share.inspecting,true);
  timeout=false;
  const fresh=frameAt(400);
  f.send(frame,{buffer:fresh.toString('base64')});await delay();
  assert.deepEqual(f.published,[png,fresh]);
  assert.equal(share.inspecting,false);
  assert.equal(f.reset(),0);
});
test('timeout recovery respects a revoked audience and stops after a second timeout',async t=>{
  for(const revoke of [true,false]){
    const f=await fixture(t,()=>{throw new DOMException('late','TimeoutError');});
    f.send(on);f.send();await delay();
    if(revoke)f.session.discussionAudience={recording:'r'};
    f.send();await delay();
    assert.equal(f.session.sharedWindow,undefined);
    assert.equal(f.inspected.length,revoke?1:2);
    assert.equal(f.published.length,0);
  }
});
test('hidden opening cannot publish until a different approved image arrives on the same signed share',async t=>{
  let allow=false;const f=await fixture(t,()=>allow);
  const blocked=[];f.session.screenSink.blocked=v=>blocked.push(v);
  f.send(on);f.send();await delay();allow=true;
  f.advance(2200);f.send();await delay();
  assert.equal(f.published.length,0);assert.deepEqual(blocked,[true]);
  const safe=createCanvas(100,80).toBuffer('image/png');
  f.send(frame,{buffer:safe.toString('base64')});await delay();
  assert.deepEqual(f.published,[safe]);assert.equal(f.reset(),0);
  f.send(off);await delay();assert.equal(f.reset(),1);
});
test('a blocked change clears the prior visual context and cannot resume itself',async t=>{
  let allow=true;const f=await fixture(t,()=>allow);
  let blocked=0;f.session.screenSink.blocked=()=>blocked++;
  f.send(on);f.send();await delay();allow=false;
  f.send(frame,{buffer:createCanvas(320,200).toBuffer('image/png').toString('base64')});await delay();
  f.send();await delay();
  assert.equal(f.published.length,1);assert.equal(f.reset(),1);assert.equal(f.inspected.length,2);
  assert.equal(blocked,1);
});
test('a desktop suggestion is never permission, only the separately cleared crop reaches Zoom voice',async t=>{
  const original=createCanvas(640,360);
  const ctx=original.getContext('2d');
  ctx.fillStyle='#ff0000';ctx.fillRect(0,0,640,360);
  ctx.fillStyle='#008800';ctx.fillRect(150,80,340,200);
  const bytes=original.toBuffer('image/png');
  let proposed=true;
  const safe=screenCheck(()=>false,async (frame,signal,post,goal,desktop)=>{
    if(proposed){proposed=false;assert.equal(desktop,true);return {region:[250,250,750,750]};}
    assert.equal(desktop,false);
    assert.notDeepEqual(frame,bytes);
    return 'Planning';
  });
  const f=await fixture(t,signal=>safe(bytes,signal,{put(){}}));
  f.send(on);f.send(frame,{buffer:bytes.toString('base64')});
  for(let i=0;i<12 && !f.published.length;i++)await delay();
  assert.equal(f.published.length,1);
  const img=await require('@napi-rs/canvas').loadImage(f.published[0]);
  assert.deepEqual([img.width,img.height],[320,180]);
  ctx.drawImage(img,0,0);
  assert.ok(ctx.getImageData(0,0,1,1).data[0]<10);
});
test('mixed desktops stay hidden on invalid geometry, a second rejection, financial content or cancellation',async()=>{
  for(const box of [[0,0,1000,1000],[-1,1,700,800],[250,250,250,750],[25,25,999,1001],[0,0,'600',600]]){
    const safe=screenCheck(()=>false,async()=>({region:box}));
    assert.equal(await safe(png,new AbortController().signal,{put(){}}),undefined);
  }
  for(const second of [null,'private@example.invalid','$100','aborted']){
    const abort=new AbortController();
    const safe=screenCheck(v=>v.includes('$'),async(b,s,p,g,desktop)=>{
      if(desktop)return {region:[250,250,750,750]};
      if(second==='aborted')abort.abort();
      return second;
    });
    assert.equal(await safe(png,abort.signal,{put(){}}),undefined);
  }
});
test('screen checks retry an unavailable upstream once but never retry a denial or revocation',async()=>{
  for(const mode of ['offline','fail','revoked','denied']){
    const ctrl=new AbortController();
    let n=0;
    const safe=screenCheck(()=>false,async()=>{
      n++;
      if(mode==='denied')return null;
      if(mode==='revoked')ctrl.abort();
      if(n===1||mode==='fail')throw Object.assign(Error('unavailable'),{retry:true});
      return 'Plan';
    });
    const result=await safe(png,ctrl.signal,{}).catch(()=>null);
    assert.equal(result?.view,mode==='offline'?'Plan':undefined);
    assert.equal(n,mode==='denied'||mode==='revoked'?1:2);
  }
});
test('native safety check uses PNG data without persistence',async()=>{
  await describeFrame(png,null,async(_,opts)=>{
    const data=JSON.parse(opts.body);assert.equal(data.store,false);
    assert.match(data.messages[1].content[0].image_url.url,/^data:image\/png;base64,/);
    return {ok:true,json:async()=>({choices:[]})};
  });
});
