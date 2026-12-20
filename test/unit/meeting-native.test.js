'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter,once}=require('node:events');
const {connectVideo}=require('../../src/surfaces/meeting/native-session');
const {createGptLiveMeetingRelay}=require('../../src/surfaces/meeting/gpt-live-relay');
const {WebSocket}=require('ws');
const http=require('node:http');

test('RTP depacketization strips extension, CSRC and padding and ignores other payloads',()=>{
  const {payload}=require('../../src/surfaces/meeting/native-rtc');
  const p=Buffer.alloc(29);
  p[0]=0xb1;p[1]=239;p.writeUInt16BE(1,18);p[24]=88;p[25]=77;p[28]=3;
  assert.deepEqual(payload(p),Buffer.from([88,77]));
  assert.equal(payload(p.subarray(0,18)),undefined);
  p[1]=102;assert.equal(payload(p),undefined);
});
function negotiation(sdp,failures=[]){
  const controller=new AbortController(),worker=new EventEmitter(),sent=[];
  let body;
  const attempts=[];
  worker.connected=true;
  worker.send=m=>sent.push(m);
  worker.disconnect=()=>{worker.connected=false;worker.exitCode=0;};
  const start=connectVideo({apiKey:'test-secret',botId:'bot',signal:controller.signal,
    config:{model:'gpt-live-1.2',store:false,audio:{format:{type:'audio/pcm'},output:{voice:'gleam'}},instructions:'Nora.'},
    post:async(_,opts)=>{
      body=JSON.parse(opts.body);
      attempts.push(opts);
      return failures.shift()||{ok:true,json:async()=>({transport:{sdp}})};
    },
    spawn:(_,args,options)=>{assert.ok(!options.env.OPENAI_API_KEY);return worker;}});
  worker.emit('message',{offer:'offer'});
  return {start,controller,worker,sent,body,attempts};
}
const media='m=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=rtpmap:111 opus/48000/2\r\nm=video 9 UDP/TLS/RTP/SAVPF 102\r\na=rtpmap:102 H264/90000\r\na=recvonly\r\n';
test('negotiation uses WebRTC media for pixels and audio, with one channel for controls',async()=>{
  const {worker,body,start,sent,controller}=negotiation(media);
  assert.deepEqual(body.transport,{sdp:'offer',type:'webrtc'});
  assert.deepEqual(body.session.audio,{output:{voice:'gleam'}});
  assert.equal(body.session.store,false);
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(sent,[{answer:media}]);
  worker.emit('message',{ready:true});
  const peer=await start;
  peer.send(JSON.stringify({type:'session.input_audio.append',audio:'AAE='}));
  assert.deepEqual(sent.at(-1),{audio:Buffer.from([0,1])});
  const photo=Buffer.from([1,2]);
  const shown=peer.publish(photo);
  assert.deepEqual(sent.at(-1),{jpeg:photo});
  worker.emit('message',{sent:true});
  assert.equal(await shown,true);
  const control=JSON.stringify({type:'session.thinking.append',content:'evidence'});
  peer.send(control);assert.deepEqual(sent.at(-1),{control});
  const out=once(peer,'message');
  worker.emit('message',{audio:Buffer.from([2,3])});
  assert.deepEqual(JSON.parse((await out)[0]),{type:'session.output_audio.delta',delta:'AgM='});
  const late=peer.publish(photo);
  controller.abort();
  assert.equal(await late,false);
  assert.equal(worker.connected,false);
  assert.doesNotMatch(JSON.stringify(sent),/test-secret/);
});
test('a temporary rejection retries the same offer once under the original deadline',async()=>{
  const f=negotiation(media,[new Response(null,{status:503})]);
  const sent=new Promise(resolve=>{f.worker.send=resolve;});
  assert.deepEqual(await sent,{answer:media});
  f.worker.emit('message',{ready:true});
  (await f.start).close();
  assert.equal(f.attempts.length,2);
  assert.equal(f.attempts[0].signal,f.attempts[1].signal);
  assert.equal(f.attempts[0].body,f.attempts[1].body);
});
test('video retry stops on abort, permanent failure or a second transient rejection',async()=>{
  const aborted=negotiation(media,[new Response(null,{status:429,headers:{'retry-after':'60'}})]);
  await new Promise(resolve=>setImmediate(resolve));
  aborted.controller.abort();
  await assert.rejects(aborted.start);
  assert.equal(aborted.attempts.length,1);
  for(const statuses of [[401],[503,503]]){
    const f=negotiation(media,statuses.map(status=>new Response(null,{status})));
    await assert.rejects(f.start);
    assert.equal(f.attempts.length,statuses.length);
    assert.equal(f.worker.connected,false);
    assert.deepEqual(f.sent,[]);
  }
});
test('session startup rejects missing video, unsupported codecs, cancellation and worker failure',async()=>{
  for(const sdp of [media.replace('video 9','video 0'),media.replace('H264','VP8'),media.replace('opus','other')]){
    const f=negotiation(sdp);
    await assert.rejects(f.start);
    assert.equal(f.worker.connected,false);
  }
  const f=negotiation(media);f.worker.emit('exit');await assert.rejects(f.start);
  const g=negotiation(media);g.controller.abort();await assert.rejects(g.start);
});
test('an actual relay socket switches audio once and retires native media on stop',async t=>{
  const server=http.createServer(),session={muted:false,direct:true,
    discussionAudience:{recording:'r',since:0,at:Date.now()},transcript:[
      {source:'recall',recording_id:'r',speaker:'Presenter',text:'What color was it?',start_seconds:1}
    ]};
  class Provider extends EventEmitter{
    constructor(){super();this.readyState=1;this.sent=[];queueMicrotask(()=>this.emit('open'));}
    send(raw){
      const m=JSON.parse(raw);this.sent.push(m);
      if(m.type==='session.start')queueMicrotask(()=>this.emit('message',JSON.stringify({type:'session.started'})));
    }
    close(){this.readyState=3;this.emit('close',1000);}
    terminate(){this.close();}
  }
  const native=new Provider();native.publish=()=>true;
  const relay=createGptLiveMeetingRelay({server,apiKey:'key',resolveBotId:()=> 'bot',getSession:()=>session,
    financial:()=>false,WebSocketClient:Provider,connectVideo:async({config})=>{
      assert.deepEqual(config.input,[]);return native;
    },logger:{log(){},warn(){}}});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const client=new WebSocket('ws://127.0.0.1:'+server.address().port+'/ws/gpt-live?token=fixture');
  t.after(()=>{client.terminate();relay.close();server.close();});
  await new Promise(resolve=>client.on('message',raw=>{if(JSON.parse(raw).type==='session.started')resolve();}));
  const original=session.voiceProviderWs;
  assert.equal(await session.screenSink.publish(Buffer.from('frame'),new AbortController().signal),true);
  assert.equal(original.readyState,3);
  assert.equal(session.voiceProviderWs,native);
  assert.ok(native.sent.some(m=>m.content?.includes('No signed-in participant')));
  assert.ok(native.sent.some(m=>m.type==='session.thinking.append'&&m.content.includes('What color')));
  client.send(JSON.stringify({type:'session.input_audio.append',audio:'AAAA'}));
  await new Promise(resolve=>setTimeout(resolve,50));
  assert.equal(native.sent.filter(m=>m.type==='session.input_audio.append').length,1);
  assert.ok(!original.sent.some(m=>m.type==='session.input_audio.append'));
  session.screenSink.reset();
  await once(client,'close');
  assert.equal(native.readyState,3);
  const back=new WebSocket(client.url),received=[];
  t.after(()=>back.terminate());
  back.on('message',raw=>received.push(JSON.parse(raw)));
  await new Promise(resolve=>back.on('message',raw=>{if(JSON.parse(raw).type==='session.started')resolve();}));
  const voice=session.voiceProviderWs;
  assert.deepEqual(voice.sent[0].session.input,[]);
  assert.ok(!voice.sent.some(m=>m.content?.includes('privacy check')));
  assert.ok(voice.sent.some(m=>m.type==='session.thinking.append'&&m.content.includes('What color')));
  for(const type of ['session.output_transcript.delta','session.output_audio.delta','session.delegation.created'])
    voice.emit('message',JSON.stringify({type,delta:'AAAA'}));
  back.send(JSON.stringify({type:'session.input_audio.append',audio:Buffer.alloc(960).toString('base64')}));
  await new Promise(resolve=>setTimeout(resolve,40));
  assert.deepEqual(received.map(m=>m.type),['nora.session','nora.mute','session.started']);
  assert.equal(session.returningFromVideo,true);
  back.send(JSON.stringify({type:'session.input_audio.append',audio:Buffer.alloc(4800,22).toString('base64')}));
  await new Promise(resolve=>setTimeout(resolve,40));
  assert.equal(session.returningFromVideo,undefined);
  let stopped=false;
  session.sharedWindow={awaitingSink:true,stop(){stopped=true;}};
  const disconnected=once(back,'close');
  voice.close();await disconnected;
  assert.equal(stopped,false);
});
