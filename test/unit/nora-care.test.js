'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {createHmac}=require('node:crypto');
const {verifySlackRequest}=require('../../src/runtime/source-attestation');
const care=require('../../src/runtime/brain/social/care');
const {opening,voiceTurn}=require('../../src/runtime/brain/social/voice');
const {plan,threadPolicy}=require('../../src/runtime/brain/social/policy');
const {valid}=require('../../src/runtime/brain/affect/judgment');
const {slackConversationPolicy}=require('../../src/surfaces/slack/conversation-policy');
const {videoNotes}=require('../../src/surfaces/slack/video-note');
const {shareVideoDraft}=require('../../src/surfaces/slack/web-api');
const {matches}=require('../../src/surfaces/slack/video-voice');
const {poses,subtitles}=require('../../src/surfaces/slack/video-render');
const action=(move,changes={})=>({move,event:'routine',workload:'none',initiative:true,subject:'we_or_our',focus:'current',...changes});

test('patience persists through the temperature range and does not authorize extras',()=>{
  for(let i=0;i<=10;i++)assert.ok(opening(i).includes(care.standard));
  assert.ok(threadPolicy.includes(care.standard));
  for(const m of ['work','close','celebrate','listen','recall','prioritize','compose','chat']){
    const d=plan(action(m),{initiative:'minimal'});
    assert.ok(d.hint.includes(care.standard));
    assert.ok(!d.hint.includes(care.initiative) && !d.hint.includes(care.scene));
  }
  for(const move of ['listen','celebrate','close','pause','chat','recall'])assert.equal(plan(action(move)).optional,false);
  assert.equal(plan(action('work',{event:'repair'})).optional,false);
  assert.ok(voiceTurn(action('work'),6,{}).hint.includes(care.initiative));
  assert.deepEqual(voiceTurn(action('work'),0,{}),{});
});
test('meaningful communication can warrant a scene, never an automatic recording',()=>{
  const d=plan(action('compose',{workload:'change_requested'}));
  assert.ok(d.hint.includes(care.scene));
  assert.equal(d.kind,'compose');
  assert.equal(slackConversationPolicy(d).attachLiveTools,false);
  assert.equal(plan(action('compose',{workload:'lookup_requested'})).kind,'work');
  assert.equal(plan(action('compose',{initiative:false})).hint.includes(care.scene),false);
  assert.equal(slackConversationPolicy(plan(action('record',{workload:'change_requested'}))).attachLiveTools,false);
  for(const patch of [{subject:'quoted_or_hypothetical'},{focus:'conversation'},{workload:'lookup_requested'}])
    assert.equal(valid(action('record',patch)),false);
});
const text='Make a short video welcoming our new teammates, who are learning Teamwork.';
const line='Please ask as often as you need. We’d rather help again than have you guess.';
function fixture(change={},overrides={}){
  const clock=()=>1797038625000;
  const event={type:'message',channel:'D2',user:'U1',ts:'1797038624.123',channel_type:'im',text,...change};
  const body={event,team_id:'T1',event_id:'E1'},rawBody=JSON.stringify(body),timestamp=String(clock()/1000);
  const signature='v0='+createHmac('sha256','test').update('v0:'+timestamp+':'+rawBody).digest('hex');
  const source=verifySlackRequest({body,rawBody,timestamp,signature,signingSecret:'test',now:new Date(clock())}).attestation;
  const sent=[],jobs=[],posts=[];
  const decision={kind:'record',level:4,plain:false};
  let claimed;
  const voice={write:async()=>line,record:async()=>({words:[{text:line,at:0}]}),matches};
  const deps={clock,authorized:async()=>true,bind:async o=>({...o,team:'T1',binding:'test'}),
    financial:t=>t.includes('$'),store:{update:async(_,fn)=>{const next=fn(claimed);if(next)claimed=next;return {changed:Boolean(next)};}},
    queue:async({connectionId,toolName,args,origin})=>jobs.push({connection_id:connectionId,tool_name:toolName,args,origin}),
    post:async(...args)=>posts.push(args),history:async()=>[event],voice,render:async()=>Buffer.from('clip'),
    share:async(channel,data,check)=>{assert.ok(await check());sent.push([channel,data.toString()]);return 'F1';},...overrides};
  const v=videoNotes(deps);
  return {event,source,decision,sent,jobs,posts,voice,request:()=>v.request(event,source,decision),execute:()=>v.execute(jobs[0])};
}
test('only one verified sender DM receives a draft, queue holds a digest',async()=>{
  const f=fixture();await f.request();await f.request();await f.request();
  assert.equal(f.jobs.length,1);
  assert.equal(JSON.stringify(f.jobs).includes('Teamwork'),false);
  assert.deepEqual(await f.execute(),{file:'F1'});
  assert.deepEqual(f.sent,[['D2','clip']]);
});
test('no recording from enthusiasm, unverified requests, threads or shared rooms',async()=>{
  for(const patch of [{channel_type:'mpim'},{channel_type:'group',channel:'C1'},{thread_ts:'1.1'},{text:'$50'},{text:'https://example.org'}]){
    const f=fixture(patch);assert.equal(await f.request(),false);assert.equal(f.jobs.length,0);
  }
  const f=fixture();f.decision.kind='compose';await f.request();f.decision.kind='record';f.event.text+=' altered';
  await f.request();assert.equal(f.jobs.length,0);
});
test('edits, audience changes, hallucinated audio and rejected scripts withhold the preview',async()=>{
  let checks=0;
  for(const overrides of [{history:async()=>[]},{authorized:async()=>++checks<2},{history:async()=>[{user:'U1',ts:'1797038624.123',text,edited:{}}]}]){
    const f=fixture({},overrides);await f.request();assert.ok((await f.execute()).message);assert.equal(f.sent.length,0);
  }
  const f=fixture();await f.request();
  f.voice.record=async()=>({words:[{text:line+' I sent it.'}]});
  await assert.rejects(f.execute());assert.equal(f.sent.length,0);
  f.voice.write=async()=>'SKIP';assert.ok((await f.execute()).message);assert.equal(f.sent.length,0);
});
test('a changed word gets one private retake with fresh access and a single delivery',async()=>{
  for(const allow of [true,false]){
    let attempts=0;
    const f=fixture({},{authorized:async()=>allow||!attempts});
    await f.request();
    f.voice.record=async script=>{
      assert.equal(script,line);
      return {words:[{text:++attempts===1?line+' Extra words.':line,at:0}]};
    };
    const result=await f.execute();
    assert.equal(attempts,allow?2:1);
    assert.equal(f.sent.length,allow?1:0);
    assert.equal(result.file,allow?'F1':undefined);
  }
});
test('a failed Slack upload never causes a new recording or a second upload',async()=>{
  let sends=0,takes=0;
  const f=fixture({},{share:async()=>{sends++;throw Error('receipt lost');}});
  f.voice.record=async()=>{takes++;return {words:[{text:line,at:0}]};};
  await f.request();
  await assert.rejects(f.execute());
  assert.equal(takes,1);
  assert.equal(sends,1);
});
test('Slack file completion needs a fresh grant, a private target and matching receipt',async()=>{
  const calls=[];
  const api=async(url,options)=>{
    calls.push({url,options});
    return {ok:true,json:async()=>({ok:true,file_id:'F1',upload_url:'https://files.slack.com/preview',files:[{id:'F1'}]})};
  };
  const send=(ch,allowed)=>shareVideoDraft(ch,Buffer.from('clip'),async()=>allowed,api);
  await assert.rejects(send('G1',true));assert.equal(calls.length,0);
  await assert.rejects(send('D2',false));assert.equal(calls.length,2);
  assert.equal(await send('D2',true),'F1');
  assert.equal(calls.at(-1).options.body.get('channel_id'),'D2');
  assert.equal(calls.at(-1).options.body.has('thread_ts'),false);
  assert.equal(calls[1].options.headers.Authorization,undefined);
});
test('motion targets the mouth only and captions reject control sequences',()=>{
  const pcm=Buffer.alloc(6000);pcm.fill(13,2000,4000);
  const changes=poses(pcm).trim().split('\n');
  assert.ok(changes.length>1 && changes.every(x=>x.includes('crop@mouth')));
  assert.throws(()=>subtitles([{text:'{override}',at:0}],2000));
  assert.match(subtitles([{text:'Welcome!',at:0}],2010),/Welcome!/);
  assert.equal(matches('We’d love that.',[{text:"We'd love that!"}]),true);
});
test('a second intent decision must agree before a script can reach the recorder',async()=>{
  const {write}=require('../../src/surfaces/slack/video-voice');
  for(const intent of ['words','skip','other','record']){
    const result=await write(text,'plain',async(_,opts)=>{
      const payload=JSON.parse(opts.body);
      assert.equal(payload.response_format.json_schema.strict,true);
      assert.equal(payload.store,false);
      assert.equal(payload.tools,undefined);
      return {ok:true,json:async()=>({choices:[{finish_reason:'stop',message:{content:JSON.stringify({intent,script:line,query:'',purpose:'private_video'})}}]})};
    });
    assert.equal(result,intent==='record'?line:'');
  }
});
test('video punctuation stays consistent when the voice provider inserts its own dash',async()=>{
  const {write,captionWords}=require('../../src/surfaces/slack/video-voice');
  const raw='Welcome\u2014ask as often as you need.';
  const script=await write(text,'plain',async()=>({ok:true,json:async()=>({choices:[{finish_reason:'stop',message:{
    content:JSON.stringify({intent:'record',purpose:'private_video',script:raw})}}]})}));
  const captions=captionWords([{text:'Welcome',at:0},{text:raw.slice(7),at:350}]);
  assert.equal(script,'Welcome, ask as often as you need.');
  assert.equal(captions.map(w=>w.text).join(''),script);
  assert.equal(captions[1].at,350);
  assert.ok(matches(script,captions));
});
test('a nonverbal smile cue is silent, while all actual words are verified',()=>{
  const {captionWords}=require('../../src/surfaces/slack/video-voice');
  const words=captionWords([{text:' [smi',at:0},{text:'le] Welcome',at:240},{text:' aboard!',at:600}]);
  assert.deepEqual(words,[{text:'Welcome',at:240},{text:' aboard!',at:600}]);
  assert.ok(matches('Welcome aboard.',words));
  assert.ok(!matches('Welcome aboard.',captionWords([{text:' [smile] Welcome aboard tomorrow.'}])));
  assert.ok(!matches('Welcome aboard.',captionWords([{text:' [private] Welcome aboard.'}])));
});
