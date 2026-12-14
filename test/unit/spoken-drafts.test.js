'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {voiceLookup}=require('../../src/surfaces/meeting/live-lookup');
const {answerDiscussion}=require('../../src/surfaces/meeting/discussion-answer');
const {voiceTurn}=require('../../src/runtime/brain/social/voice');

function room(t){
  t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});
  const state={revision:'A',direct:true,available:true,reads:[],checks:[],lines:[],grant:false};
  const bridge=voiceLookup({bot:'room',scopeNow:()=>({revision:state.revision}),
    direct:()=>state.direct,available:()=>state.available,canLookup:()=>state.grant,logger:{},
    onSubmitted:(text,mismatch,started,compose,recover)=>{state.recover=recover;},
    appraisal:()=>state.decision,store:{update:async()=>({changed:true})},
    financial:s=>s.includes('restricted'),discussion:()=>'Only authorized participant remarks',
    send:e=>{if(e.type==='session.commentary.append')state.lines.push(e.content);},
    answer:async o=>{state.reads.push(o);return {text:'Document answer.',sources:[]};},
    recap:async(q,excerpts,history,signal,context)=>{
      state.checks.push({q,excerpts,history,signal,context});
      await state.block;
      return {text:context.compose?'The draft.':'The correction.',sources:[]};
    }});
  t.after(bridge.cancel);
  let clock=0;
  const input=delta=>{
    bridge.resume();
    clock+=5000;
    bridge.hear({type:'session.input_transcript.delta',delta,start_ms:clock,end_ms:clock+500});
  };
  const tick=async()=>{t.mock.timers.tick(2000);await new Promise(setImmediate);};
  const decide=async(route,move='work',extra={})=>{
    state.decision={route,move,focus:'last',...extra};
    bridge.classified(state.decision);
    await tick();
  };
  const native=(question,delta)=>{input(question);bridge.delivered({delta});};
  return {state,bridge,input,native,tick,decide};
}

for(const provider of [false,true])test('an indirect correction after a native answer uses only the current conversation, provider first '+provider,async t=>{
  const {native,input,state,bridge,decide}=room(t);
  native('Did they agree?', 'We have no approval.');
  input('What did I want left out?');
  if(provider){
    state.decision={route:'followup',move:'work',focus:'last'};
    await bridge.delegate({delegation:{target:'client',id:'first'}});
  }
  await decide('followup');
  await bridge.delegate({delegation:{target:'client',id:'late'}});
  assert.deepEqual(state.lines,['The correction.']);
  assert.equal(state.reads.length,0);
  assert.equal(state.checks[0].context.previousQuestion,'Did they agree?');
  assert.equal(state.checks[0].context.lastReply,'We have no approval.');
});

test('wording, revision and decision check retain the scoped original request across intervening turns',async t=>{
  const {input,state,bridge,decide}=room(t);
  input('Request an extension.');await decide('general','compose');
  bridge.delivered({delta:'A proposal.'});
  input('Make it shorter.');await decide('general','compose');
  bridge.delivered({delta:'Shorter proposal.'});
  input('Has anyone agreed?');await decide('followup','work',{sources:['meeting']});
  assert.deepEqual(state.lines,['The draft.','The draft.','The correction.']);
  assert.deepEqual(state.checks.at(-1).context.earlierRequests,['Request an extension.']);
  assert.equal(state.reads.length,0);
  state.revision='B';
  assert.equal(bridge.context().earlierRequests,undefined);
  assert.equal(bridge.context().lastReply,undefined);
});

test('already spoken or unrelated group replies stay out of the fallback',async t=>{
  const {input,state,bridge,decide,native}=room(t);
  native('What is two plus five?','Seven.');
  native('Double it.','Fourteen.');
  await decide('followup');
  state.direct=false;
  input('Could we write this together?');await decide('general','compose');
  input('And after that?');await decide('followup');
  assert.equal(state.checks.length,0);
  assert.equal(state.lines.length,0);
});

test('actual document questions still open the authorized source after a draft',async t=>{
  const {input,state,decide}=room(t);
  state.grant=true;
  input('Write an invitation.');await decide('general','compose');
  input('Who prepares it according to our guide?');await decide('knowledge','work',{sources:['confluence'],focus:'current'});
  assert.equal(state.checks.length,1);
  assert.equal(state.reads.length,1);
  assert.deepEqual(state.lines,['The draft.','Document answer.']);
});

for(const change of ['interruption','mute','audience','group','native'])test('a pending draft is withheld after '+change,async t=>{
  const {input,bridge,state,tick,decide}=room(t);
  state.grant=true;
  let release;state.block=new Promise(resolve=>{release=resolve;});
  input('Please draft that.');await decide('general','compose');
  assert.equal(state.checks.length,1);
  await tick();
  if(change==='interruption')bridge.resume();
  if(change==='mute')state.available=false;
  if(change==='audience')state.revision='B';
  if(change==='group')state.direct=false;
  if(change==='native')bridge.delivered({delta:'Already answered.'});
  release();await tick();
  assert.deepEqual(state.lines,[]);
});

test('the edit uses only financial-safe meeting inputs, validates output, and keeps role boundaries',async()=>{
  const calls=[],financial=text=>text.includes('restricted');
  const post=async(url,body)=>{
    calls.push(body);
    return {data:{content:[{type:'text',text:'restricted answer'}]}};
  };
  const invoke=q=>answerDiscussion(q,'Pat asked about feedback.',[{question:'private doc'},
    {question:'restricted estimate',discussion:true},{question:'Request feedback',discussion:true}],
    AbortSignal.timeout(500),financial,{lastReply:'A proposal.'},post);
  await invoke('restricted question');
  assert.equal(calls.length,0);
  const answer=await invoke('What did I request?');
  assert.doesNotMatch(answer.text,/restricted/);
  assert.equal(calls.length,1);
  const {system,messages}=calls[0];
  assert.doesNotMatch(system,/Pat|A proposal/);
  assert.equal(messages[0].role,'user');
  assert.doesNotMatch(messages[0].content,/private doc|restricted/);
  assert.deepEqual(JSON.parse(messages[0].content).prior,['Request feedback']);
});

test('delivery temperature never invites additional work in a draft',()=>{
  for(const level of [0,5,10]){
    const hint=voiceTurn({move:'compose',event:'routine',initiative:true,focus:'current'},level,{}).hint;
    assert.doesNotMatch(hint||'',/one small addition/);
  }
});
test('a provider opening and speculative draft are withheld until checked audio begins',async t=>{
  const {createVoiceFloor}=require('../../src/surfaces/meeting/voice-floor');
  const {state,bridge,input}=room(t);
  const sent=[],caption=delta=>({type:'session.output_transcript.delta',delta});
  const audio={type:'session.output_audio.delta',delta:Buffer.alloc(960,7).toString('base64')};
  const floor=createVoiceFloor({current:()=>true,waitingForLine:bridge.waitingForLine,
    send:e=>sent.push(e),delivered:bridge.delivered});
  input('Polish my note.');
  state.decision={move:'compose',route:'general'};
  let release;state.block=new Promise(resolve=>{release=resolve;});
  const read=bridge.delegate({delegation:{target:'client',id:'draft'}});
  await new Promise(setImmediate);
  floor.output(caption('Unchecked suggestion'));floor.output(audio);
  assert.deepEqual(sent,[]);
  release();await read;
  t.mock.timers.tick(1000);
  floor.output(caption('Checked answer'));floor.output(audio);
  assert.deepEqual(sent,[caption('Checked answer'),audio]);
  assert.deepEqual(state.lines,['The draft.']);
});

test('only the completed dictation ends at a pause, keeping the last word and the next turn',()=>{
  const {createVoiceFloor}=require('../../src/surfaces/meeting/voice-floor');
  const say=delta=>({type:'session.output_transcript.delta',delta});
  const pcm=(v,ms=20)=>Buffer.alloc(ms*48,v).toString('base64');
  const sound=(v,ms)=>({type:'session.output_audio.delta',delta:pcm(v,ms)});
  const heard=[];
  const floor=createVoiceFloor({current:()=>true,send:(e,audible)=>{
    if(audible)heard.push('audio');
    if(e.type==='session.output_transcript.delta')heard.push(e.delta);
  }});
  floor.submitted("We're waiting.",false,0,true);
  floor.output(say(' We’re'));floor.output(sound(4));floor.output(sound(0,320));
  floor.output(say(' waiting'));floor.output(sound(7));floor.output(sound(8));
  floor.output(sound(0,200));floor.output(say(' We promise'));floor.output(sound(9));
  assert.deepEqual(heard,[' We’re','audio',' waiting','audio','audio']);
  floor.input(pcm(7,220));floor.input(pcm(0,1100));
  floor.output(say('Next reply'));floor.output(sound(7));
  assert.deepEqual(heard.slice(-2),['Next reply','audio']);
});

test('only transient failures are retried once and a cancelled draft stays cancelled',async()=>{
  for(const status of [503,403,400,'cancel','busy']){
    const controller=new AbortController();
    let attempts=0;
    const run=()=>answerDiscussion('Say it briefly','Speaker words',[],controller.signal,()=>false,{compose:true},
      async()=>{
        attempts++;
        if(status==='cancel')controller.abort();
        if(attempts===1 || status==='busy')throw Object.assign(new Error('unavailable'),
          {response:{status:typeof status==='number'?status:503}});
        return {data:{content:[{type:'text',text:'{"line":"Reviewed."}'}]}};
      });
    if(status===503)assert.equal((await run()).text,'Reviewed.');
    else await assert.rejects(run);
    assert.equal(attempts,status===503 || status==='busy'?2:1);
  }
});

test('a silent provider gets one recovery while playback and interruptions retire it',()=>{
  const {createVoiceFloor}=require('../../src/surfaces/meeting/voice-floor');
  for(const path of ['silence','played','interrupted','disconnected']){
    let clock=0,calls=0;
    const floor=createVoiceFloor({current:()=>true,send(){},now:()=>clock});
    const pcm=v=>Buffer.alloc(960,v).toString('base64');
    floor.submitted('Checked',false,0,true,()=>calls++);
    if(path==='played')floor.output({type:'session.output_audio.delta',delta:pcm(7)});
    if(path==='interrupted')floor.input(pcm(7));
    if(path==='disconnected')floor.reset();
    clock=2000;floor.input(pcm(0));assert.equal(calls,0);
    clock=3000;floor.input(pcm(0));clock+=4000;floor.input(pcm(0));
    assert.equal(calls,path==='silence'?1:0);
  }
});

test('recovery cannot repeat a spoken answer or cross a new audience',async t=>{
  const {state,bridge,input,decide}=room(t);
  input('Edit this');await decide('general','compose');
  const again=state.recover;
  assert.equal(typeof again,'function');
  state.revision='B';again();
  state.revision='A';bridge.delivered({delta:'Heard.'});again();
  assert.equal(state.lines.length,1);
  input('Reword it.');await decide('general','compose');
  state.recover();
  assert.deepEqual(state.lines,['The draft.','The draft.','The draft.']);
});

test('a native answer wins when a matching delegation is late', async t=>{
  const {native,state,bridge}=room(t);
  native('What had I asked for?', 'Review only.');
  state.decision={route:'this_meeting',move:'recall'};
  await bridge.delegate({delegation:{target:'client',id:'late'}});
  assert.equal(bridge.waitingForLine(),false);
  assert.equal(state.checks.length,0);
  assert.deepEqual(state.lines,[]);
});

test('only the edited line can reach voice, never the unsupported draft or an incomplete response',async()=>{
  const candidate={draft:'We will send a new date.',unsupported:['will send'],line:'Could we have another day?'};
  const run=async(stop_reason,line=candidate.line)=>answerDiscussion('Please reword this.','',[],AbortSignal.timeout(1000),
    text=>text.includes('protected'),{compose:true},async(url,body)=>{
      assert.ok(body.output_config.format.schema.required.includes('line'));
      return {data:{stop_reason,content:[{type:'text',text:JSON.stringify({...candidate,line})}]}};
    });
  assert.equal((await run('end_turn')).text,candidate.line);
  assert.doesNotMatch((await run('max_tokens')).text,/will send|another day/);
  assert.doesNotMatch((await run('end_turn','protected')).text,/protected|will send/);
});
