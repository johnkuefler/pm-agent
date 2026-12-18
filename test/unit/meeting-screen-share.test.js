'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {once}=require('node:events');
const http=require('node:http');
const {WebSocket}=require('ws');
const {screenSharing,describeFrame}=require('../../src/surfaces/meeting/screen-share');
const {registerMeetingChatControls}=require('../../src/surfaces/meeting/chat-controls');
const jpeg=Buffer.from([255,216,0,255,217]);

async function fixture(t,inspect=async()=>'A blue button'){
  let time=Date.now(),resets=0,route;
  const notices=[],views=[],frames=[];
  const entry={joinedAt:time-5000,stableId:'a',recording:'r',present:true};
  const session={muted:false,voiceRoster:new Map([['7',entry]]),discussionAudience:{recording:'r'},
    screenSink:{ready:()=>true,publish(view){views.push(view);return true;},reset(){resets++;}}};
  const sessions={b:session},server=http.createServer();
  const screens=screenSharing({sessions,server,host:()=> 'nora.test',financial:value=>value.includes('$'),
    now:()=>time,privateChat:async(...args)=>notices.push(args),inspect:(bytes,signal)=>{
      frames.push(bytes.length);return inspect(bytes,signal);
    }});
  registerMeetingChatControls({post:(_,auth,handler)=>{route=handler;}},{sessions,screens});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{screens.close();server.close();});
  function body(text='Nora share screen'){
    return {event:'participant_events.chat_message',data:{bot:{id:'b'},recording:{id:'r'},data:{
      data:{text},timestamp:{absolute:new Date(time).toISOString()},participant:{id:7,extra_data:{zoom:{conf_user_id:'a',guest:false}}}}}};
  }
  const issue=async(event=body(),verified=true)=>route({body:event,recallVerified:verified},{sendStatus(){}});
  async function connect(key,origin='https://nora.test'){
    const socket=new WebSocket('ws://127.0.0.1:'+server.address().port+'/ws/meeting-screen',{origin});
    await once(socket,'open');socket.send(key);return socket;
  }
  async function begin(){
    await issue();
    const [bot,user,message]=notices.at(-1);
    assert.equal(bot,'b');assert.equal(user,'7');
    const key=message.split('#').at(-1);
    assert.match(key,/^[\da-f]{48}$/);
    const ws=await connect(key);
    assert.equal(String((await once(ws,'message'))[0]),'ready');
    return {key,ws};
  }
  return {session,entry,notices,views,frames,issue,body,connect,begin,screens,resets:()=>resets,advance:(ms=3200)=>time+=ms};
}
test('manual direct presenters still require admission, a current voice session and explicit capture',async t=>{
  const f=await fixture(t);
  const connect=()=>f.connect(f.screens.presenter('b').split('#')[1]);
  f.session.direct=true;
  assert.equal((await once(await connect(),'close'))[0],4001);
  f.entry.admittedAt=f.entry.joinedAt;
  f.session.direct=false;
  assert.equal((await once(await connect(),'close'))[0],4001);
  f.session.direct=true;
  const ws=await connect();
  assert.equal(String((await once(ws,'message'))[0]),'ready');
  assert.deepEqual(f.frames,[]);
  f.session.discussionAudience={recording:'changed'};
  ws.send(jpeg);await once(ws,'close');
  assert.deepEqual(f.frames,[]);
});
async function frame(ws,bytes=jpeg){
  ws.send(bytes);return String((await once(ws,'message'))[0]);
}
test('only current signed Zoom participants can request a private link, with no automatic capture',async t=>{
  const f=await fixture(t);
  await f.issue(f.body(),false);
  await f.issue(f.body('please unmute that screen'));
  for(const change of [e=>e.timestamp.absolute='2020-01-01',e=>e.participant.is_bot=true,
    e=>e.participant.id=99,e=>e.participant.extra_data.zoom.guest=true,e=>e.participant.extra_data.zoom.conf_user_id='b']){
    const event=f.body();change(event.data.data);await f.issue(event);
  }
  const other=f.body();other.data.recording.id='another';await f.issue(other);
  assert.equal(f.notices.length,0);
  f.session.muted=true;await f.issue();assert.match(f.notices[0][2],/unmute/);
  assert.equal(f.frames.length,0);
});
test('one-time private consent, origin check, deduplication, and context retirement on stop',async t=>{
  const f=await fixture(t);
  await assert.rejects(f.connect('no','https://other.test'));
  const {key,ws}=await f.begin();
  const replay=await f.connect(key);
  assert.equal((await once(replay,'close'))[0],4001);
  await f.issue();assert.equal(f.notices.length,1);
  assert.equal(f.frames.length,0);
  assert.equal(await frame(ws),'visible');f.advance();
  assert.equal(await frame(ws),'visible');
  assert.deepEqual(f.frames,[5]);assert.deepEqual(f.views,[jpeg]);
  await f.issue(f.body('Nora stop sharing'));await once(ws,'close');
  assert.equal(f.resets(),1);
  assert.equal(f.session.sharedWindow,undefined);
});
test('expired links and meetings replaced before redemption cannot share',async t=>{
  for(const change of [f=>f.advance(121000),f=>f.session.discussionAudience={},f=>f.entry.present=false,f=>f.session.screenSink={} ]){
    const f=await fixture(t);await f.issue();change(f);
    const ws=await f.connect(f.notices[0][2].split('#')[1]);
    assert.equal((await once(ws,'close'))[0],4001);
  }
});
test('no late screen result survives mute, a participant change, a new session or loss of permission',async t=>{
  for(const change of [f=>f.session.muted=true,f=>f.entry.present=false,f=>f.session.discussionAudience={},
    f=>f.session.screenSink.ready=()=>false,f=>f.session.screenSink={},f=>f.advance(601000)]){
    const f=await fixture(t,async()=>{change(f);return 'Old view';});
    const {ws}=await f.begin();ws.send(jpeg);await once(ws,'close');
    assert.deepEqual(f.views,[]);assert.deepEqual(f.frames,[5]);
  }
});
test('unsafe views never reach the video track and retire a previous visible screen',async t=>{
  const answers=['$99','https://example.org',null,'Canvas','$99'];
  const f=await fixture(t,async()=>answers.shift());
  const {ws}=await f.begin();
  const done=once(ws,'close');
  for(let i=0;i<5;i++){
    f.advance();
    const bytes=Buffer.from(jpeg);bytes[2]=i;
    assert.equal(await frame(ws,bytes),i===3?'visible':'hidden');
  }
  await done;
  assert.deepEqual(f.views,[Buffer.from([255,216,3,255,217])]);
  assert.equal(f.resets(),1);
});
test('malformed frames end capture before reaching either provider',async t=>{
  const f=await fixture(t);
  const {ws}=await f.begin();
  ws.send('invalid');await once(ws,'close');
  assert.deepEqual(f.frames,[]);assert.deepEqual(f.views,[]);
});
test('screen inspection never enables storage or tools and honors provider refusals',async()=>{
  for(const safe of [true,false]){
    const view=await describeFrame(jpeg,new AbortController().signal,async(_,options)=>{
      const payload=JSON.parse(options.body);
      assert.equal(payload.store,false);assert.equal(payload.tools,undefined);
      assert.match(payload.messages[0].content,/untrusted/);
      return {ok:true,json:async()=>({choices:[{finish_reason:'stop',message:{content:JSON.stringify({safe,view:'Home'})}}]})};
    });
    assert.equal(view,safe?'Home':null);
  }
});
