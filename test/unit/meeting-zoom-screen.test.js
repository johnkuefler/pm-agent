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
    describe:async(bytes,signal)=>{inspected.push(bytes);return check(signal);}});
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
test('a Zoom start can outlive an unbound voice connection, but a published screen cannot switch peers',async t=>{
  const f=await fixture(t);
  f.send(on);await delay();
  const share=f.session.sharedWindow,sink=f.session.screenSink;
  delete f.session.screenSink;
  f.send();await delay();
  assert.equal(share.awaitingSink,true);
  assert.deepEqual(f.published,[]);
  f.session.screenSink={...sink};
  f.send();await delay();
  assert.equal(share.awaitingSink,false);
  assert.deepEqual(f.published,[png]);
  f.session.screenSink=sink;
  assert.equal(share.valid(),false);
  f.send();await delay();
  assert.equal(f.session.sharedWindow,undefined);
});
test('failed video startup clears connecting state without resetting working audio',async t=>{
  const f=await fixture(t);
  let unseen=0;
  f.session.screenSink.unseen=()=>unseen++;
  f.session.screenSink.publish=async()=>{throw Error('unavailable');};
  f.send(on);f.send();await delay();f.send(off);await delay();
  assert.equal(unseen,1);
  assert.equal(f.session.sharedWindow,undefined);
  assert.equal(f.reset(),0);
  assert.deepEqual(f.inspected,[]);
});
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
test('normal stop retires frames before the active spoken answer finishes',async t=>{
  const f=await fixture(t);
  let finish;
  f.session.screenSink.finishSpeech=done=>{finish=done;};
  f.send(on);f.send();await delay();
  const share=f.session.sharedWindow;
  f.send(off);f.send();await delay();
  assert.equal(share.valid(),false);
  assert.equal(f.session.sharedWindow,undefined);
  assert.equal(f.published.length,1);
  assert.equal(f.reset(),0);
  finish();
  assert.equal(f.reset(),1);
});
test('slow first frame has a startup window but stop still revokes immediately',async t=>{
  const f=await fixture(t);
  f.send(on);await delay();f.advance(9500);f.send();await delay();
  assert.deepEqual(f.published,[png]);f.send(off);await delay();
  assert.equal(f.reset(),1);
  f.send(on);await delay();f.advance(24000);f.send();await delay();
  assert.equal(f.published.length,1);
});
test('an unseen share stays distinct from earlier visible evidence in the same room',async t=>{
  const f=await fixture(t);
  let unseen=0;
  f.session.screenSink.unseen=()=>unseen++;
  f.send(on);f.send(off);await delay();
  assert.equal(unseen,1);
  f.send(on);f.send();await delay();f.send(off);await delay();
  assert.equal(unseen,1);
  f.send(on);await delay();
  f.session.discussionAudience={recording:'r'};
  f.send(off);await delay();
  assert.equal(unseen,1);
});
test('muted, unadmitted and wrong-recording presenters cannot initiate capture',async t=>{
  const f=await fixture(t);
  f.session.muted=true;f.send(on);f.send();await delay();
  f.session.muted=false;f.member.present=false;f.send(on);f.send();await delay();
  f.member.present=true;f.member.recording='other';f.send(on);f.send();await delay();
  assert.equal(f.inspected.length,0);
});
test('stop, mute, lost authorization and audience changes retire frames and delayed coaching',async t=>{
  for(const retire of [f=>f.send(off),f=>f.session.muted=true,f=>f.session.discussionAudience={recording:'r'},
    f=>delete f.sessionTokens[token],f=>f.member.present=false,f=>f.ws.close(),f=>f.advance(8000),
    f=>f.send(frame,{},{bot:{id:'other'}}),f=>f.send(frame,{},{recording:{id:'other'}})]){
    const gate=Promise.withResolvers(),observed=[];
    const f=await fixture(t,()=>gate.promise);
    f.session.screenSink.observe=v=>observed.push(v);
    f.send(on);f.send();await delay();assert.deepEqual(f.published,[png]);
    retire(f);await delay();f.send();await delay();gate.resolve({view:'old'});await delay();
    assert.equal(f.published.length,1);assert.equal(f.session.sharedWindow,undefined);
    assert.deepEqual(observed,[]);assert.equal(f.reset(),1);
  }
});
const picture=w=>createCanvas(w,200).toBuffer('image/png');
const show=(f,bytes)=>f.send(frame,{buffer:bytes.toString('base64')});
test('a stalled description never stalls full frames, and stale results cannot trigger coaching',async t=>{
  const gate=Promise.withResolvers(),observed=[];
  const f=await fixture(t,()=>gate.promise);
  f.session.screenSink.observe=({view})=>observed.push(view);
  f.send(on);f.send();await delay();
  const share=f.session.sharedWindow;
  assert.equal(share.visibility,'visible');
  Object.assign(share,{view:'old',draft:{},pending:{}});
  const b=picture(300),c=picture(400);
  show(f,b);await delay();show(f,c);await delay();
  assert.deepEqual(f.published,[png,b,c]);
  assert.equal(f.inspected.length,1);
  for(const key of ['view','draft','pending'])assert.equal(share[key],undefined);
  gate.resolve({view:'record'});
  await delay();
  assert.deepEqual(f.inspected,[png,c]);assert.deepEqual(observed,['record']);
  assert.equal(share.inspecting,false);
});
test('first and later desktop views stay full size even when no safe summary can be produced',async t=>{
  let mode='empty';
  const f=await fixture(t,()=>{
    if(mode==='timeout')throw new DOMException('late','TimeoutError');
    if(mode==='failure')throw new Error('offline');
    if(mode==='empty')return;
    return {view:'new',crop:picture(200)};
  });
  const original=createCanvas(640,360),ctx=original.getContext('2d');
  ctx.fillStyle='red';ctx.fillRect(0,0,100,360);
  ctx.fillStyle='blue';ctx.fillRect(100,0,540,360);
  const bytes=original.toBuffer('image/png');
  f.send(on);show(f,bytes);await delay();
  mode='timeout';f.send();await delay();
  mode='failure';show(f,bytes);await delay();
  mode='full';f.send();await delay();
  assert.deepEqual(f.published,[bytes,png,bytes,png]);
  assert.equal(f.reset(),0);assert.equal(f.session.sharedWindow.visibility,'visible');
  f.send(off);await delay();assert.equal(f.reset(),1);
});
test('rechecking a coaching goal does not republish a duplicate frame',async t=>{
  const f=await fixture(t,()=>({view:'Plan'}));
  f.send(on);f.send();await delay();
  f.session.sharedWindow.goal={mode:'guide'};
  f.send();await delay();f.send();await delay();
  assert.equal(f.inspected.length,2);assert.equal(f.published.length,1);
});
test('native coaching requests text only with no visibility decision or cropping',async()=>{
  const result=await describeFrame(png,null,async(_,opts)=>{
    const data=JSON.parse(opts.body);
    assert.deepEqual(data.response_format.json_schema.schema.required,['view','note']);
    assert.equal(data.store,false);assert.equal(data.tools,undefined);
    return {ok:true,json:async()=>({choices:[{finish_reason:'stop',message:{content:'{"view":"Board"}'}}]})};
  },undefined,true);
  assert.equal(result,'Board');
});
test('changing video keeps the last saved note as context even without a stable coaching view',async t=>{
  const gate=Promise.withResolvers(),contexts=[];
  const safe=screenCheck(()=>false,async(_,signal,post,input)=>{
    contexts.push(input);
    return {view:'Chart',note:input?.previousNote?'':'Chart 420'};
  });
  const f=await fixture(t,signal=>safe(png,signal,f.session.sharedWindow));
  f.session.screenSink.record=async(share,at,text)=>{
    await gate.promise;
    share.lastNote=text;
  };
  f.send(on);f.send();await delay();
  show(f,picture(320));await delay();
  assert.equal(f.published.length,2);
  assert.deepEqual(contexts,[undefined]);
  gate.resolve();await delay();
  assert.equal(contexts[1].previousNote,'Chart 420');
  assert.equal(contexts[1].previous,undefined);
  f.send(off);await delay();f.send(on);f.send();await delay();
  assert.equal(contexts.length,3);
  assert.equal(contexts[2],undefined);
});
test('visible frames use their own timestamp and do not save text after revocation',async t=>{
  const gate=Promise.withResolvers(),items=[];
  let description={view:'Board',note:'Board: Draft'};
  const f=await fixture(t,()=>description);
  f.session.screenSink.record=(share,at,text)=>items.push({at,text});
  f.send(on);f.send();await delay();
  assert.deepEqual(items,[{at:f.session.sharedWindow.latest,text:'Board: Draft'}]);
  description=gate.promise;
  show(f,picture(320));await delay();f.send(off);await delay();
  gate.resolve({view:'Changed',note:'Late note'});await delay();
  assert.equal(items.length,1);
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
test('screen descriptions use PNG data without persistence',async()=>{
  await describeFrame(png,null,async(_,opts)=>{
    const data=JSON.parse(opts.body);assert.equal(data.store,false);
    assert.match(data.messages[1].content[0].image_url.url,/^data:image\/png;base64,/);
    return {ok:true,json:async()=>({choices:[]})};
  });
});
