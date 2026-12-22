'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {voiceLookup}=require('../../src/surfaces/meeting/live-lookup');
const {answerDiscussion}=require('../../src/surfaces/meeting/discussion-answer');
const {voiceTurn}=require('../../src/runtime/brain/social/voice');

function room(t,dictate,resolve){
  t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});
  const state={revision:'A',direct:true,available:true,reads:[],checks:[],lines:[],grant:false};
  const bridge=voiceLookup({bot:'room',scopeNow:()=>({revision:state.revision}),
    direct:()=>state.direct,available:()=>state.available,canLookup:()=>state.grant,logger:{},
    onSubmitted:(text,mismatch,started,compose,recover)=>{state.recover=recover;},
    dictate,resolve,bufferedReply:()=>state.buffered,references:async()=>{},appraisal:()=>state.decision,store:{update:async()=>({changed:true})},
    financial:s=>s.includes('restricted'),discussion:()=>state.excerpts||'Only authorized participant remarks',
    send:e=>{(state.events??=[]).push(e);if(e.type==='session.commentary.append')state.lines.push(e.content);},
    answer:async o=>{state.reads.push(o);return state.answer || {text:'Document answer.',sources:[]};},
    recap:async(q,excerpts,history,signal,context)=>{
      state.checks.push({q,excerpts,history,signal,context});
      if(context.preview)return state.candidate;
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

for(const change of ['none','revoked','scope','mute','withheld','group','expired','mismatch'])test('checked screen speech and deferred source continuity: '+change,async t=>{
  const dictated=[];
  const {state,input,bridge,decide}=room(t,text=>dictated.push(text));
  state.grant=true;
  state.answer={text:'The screen showed 47.',sources:[{resource:'agency:meeting:one',documentId:'one'}],
    sourceMismatch:change==='mismatch',timing:{readback:true},briefTurn:{route:'history',urls:['one']}};
  input('What was on the slide?');
  const request=decide('history');
  if(change==='withheld')bridge.waitingForLine(true);
  await request;
  assert.deepEqual([...dictated,...state.lines],['The screen showed 47.']);
  assert.equal(dictated.length,change==='withheld'?1:0);
  const cues=()=>state.events.filter(e=>e.content.startsWith('Verified sources'));
  assert.equal(cues().length,0);
  if(change==='revoked')state.grant=false;
  if(change==='scope')state.revision='B';
  if(change==='mute')bridge.cancel();
  if(change==='group')state.direct=false;
  if(change==='expired')t.mock.timers.tick(61000);
  bridge.resume();bridge.resume();
  assert.equal(cues().length,['revoked','scope','mute'].includes(change)?0:1);
  if(['none','withheld','expired','mismatch'].includes(change)){
    input('Could you say that again?');
    state.decision={route:'history',move:'work',focus:'last',restatement:'The screen showed 47.'};
    bridge.classified(state.decision);
    if(change==='none')bridge.delivered({delta:'47.'});
    await new Promise(setImmediate);
    assert.equal(state.reads.length,['none','withheld'].includes(change)?1:2);
    t.mock.timers.tick(200);
    await new Promise(setImmediate);
    assert.equal(state.reads.length,change==='none'?1:2);
  }
});

for(const change of ['plays','quiet','delegated','interrupted','new date'])test('a checked follow-up yields only to active audio: '+change,async t=>{
  const {state,input,bridge,decide,tick}=room(t);
  state.grant=true;
  state.answer={text:'The screen showed 47.',sources:[{resource:'agency:meeting:one',documentId:'one'}],
    briefTurn:{route:'history',urls:['one']}};
  input('What was on the slide?');
  await decide('history');
  input('What was that figure again?');
  state.buffered=true;
  state.decision={move:'work',focus:'last',route:'history',detail:'personal_history',compact:true,
    ...(change==='new date' && {callDate:'2026-12-01'})};
  bridge.classified(state.decision);
  await new Promise(setImmediate);
  if(change==='new date')return assert.equal(state.reads.length,2);
  assert.equal(state.reads.length,1);
  if(change==='plays')bridge.delivered({delta:'47.'});
  if(change==='interrupted')bridge.resume();
  if(change==='delegated'){
    await bridge.delegate({delegation:{target:'client',id:'recheck'}});
    assert.equal(state.reads.length,2);
  }
  await tick();
  assert.equal(state.reads.length,['plays','interrupted'].includes(change)?1:2);
});

test('a checked restatement retains its citation and bypasses the long running transcript',async t=>{
  const {state,bridge,input,decide}=room(t);
  state.grant=true;
  state.excerpts='x'.repeat(7000);
  let preview;
  state.answer={text:'The kite.',sources:[{resource:'meeting',documentId:'one'}],briefTurn:{route:'history',urls:['one']},
    prepareHistory:question=>{preview=question;return {};}};
  input('What did we decide?');
  await decide('history');
  input('Say that again?');
  state.decision={move:'work',route:'history',restatement:'The kite.'};
  bridge.classified(state.decision);
  bridge.delivered({delta:'The kite.'});
  input('Why?');
  assert.equal(bridge.context().topic,'earlier meeting');
  assert.equal(bridge.prepare(new AbortController().signal),true);
  assert.equal(preview,'Why?');
  state.revision='B';
  assert.equal(bridge.context().topic,undefined);
});

test('a new update after a cited call does not trigger a blind read on appraisal timeout',async t=>{
  const {state,bridge,input,decide}=room(t,undefined,async()=>null);
  state.grant=true;
  state.answer={text:'The kite.',sources:[{resource:'meeting',documentId:'one'}],briefTurn:{route:'history',urls:['one']}};
  input('What did we decide?');
  await decide('history');
  input('We changed our minds.');
  state.decision=null;
  await bridge.delegate({delegation:{target:'client',id:'next'}});
  assert.equal(state.reads.length,1);
  assert.deepEqual(state.lines,['The kite.']);
  assert.equal(bridge.waitingForLine(),false);
});

test('a native reply after a screen handoff is not interrupted by a late undated lookup',async t=>{
  const {state,native,decide}=room(t);
  state.grant=true;
  native('What was the reason?', 'Because the forecast');
  await decide('history','work',{focus:'current'});
  assert.equal(state.reads.length,0);
  assert.deepEqual(state.lines,[]);
});

for(const change of ['same','record','text','date'])test('late dated check during a spoken slide answer: '+change,async t=>{
  const dictate=[];
  const {state,input,bridge,decide}=room(t,text=>dictate.push(text));
  const callDate='2026-12-10',readback='Harbor';
  state.grant=true;
  const answer={text:'Harbor 42',timing:{readback:true},briefTurn:{route:'history',callDate},
    sources:[{resource:'agency:meeting:one',documentId:'one'}]};
  state.answer=answer;
  input('What was on the Harbor slide yesterday?');
  await decide('history','work',{callDate,readback});
  input('And the Harbor slide?');
  bridge.delivered({delta:'It said Harbor'});
  if(change==='record')state.answer={...answer,sources:[{resource:'agency:meeting:two',documentId:'two'}]};
  if(change==='text')state.answer={...answer,text:'Harbor 57'};
  state.events=[];
  const request=decide('history','work',{readback,callDate:change==='date'?'2026-12-09':callDate});
  assert.equal(bridge.waitingForLine(),change==='date');
  await request;
  assert.equal(state.reads.length,2);
  if(change==='same'){
    assert.deepEqual(state.events,[]);
    assert.deepEqual(dictate,[]);
  }else assert.equal([...state.lines,...dictate].length,2);
});

test('a finished native follow-up is not spoken twice by a delayed history decision',async t=>{
  const {state,bridge,input,decide}=room(t);
  state.grant=true;
  state.answer={text:'The kite.',sources:[{resource:'meeting',documentId:'one'}],briefTurn:{route:'history',urls:['one']}};
  input('What did we decide?');
  await decide('history');
  input('Why?');
  bridge.delivered({delta:'It was windy.'});
  await decide('history');
  assert.equal(state.reads.length,1);
});

for(const change of ['none','current','interrupt','scope','access'])test('history previews stay bound to the last direct exchange: '+change,async t=>{
  const {state,bridge,input,decide}=room(t);
  let draft;
  state.grant=true;
  state.answer={text:'The slide showed 42.',sources:[{resource:'meeting',documentId:'one'}],
    briefTurn:{route:'history',urls:['one']},prepareHistory:(q,signal)=>draft={q,signal}};
  input('What was on the slide yesterday?');
  await decide('history');
  input('Why?');
  if(change==='scope')state.revision='B';
  if(change==='access')state.grant=false;
  bridge.prepare(new AbortController().signal);
  if(['scope','access'].includes(change))return assert.equal(draft,undefined);
  assert.equal(draft.q,'Why?');
  assert.equal(state.reads.length,1);
  if(change==='interrupt')input('Actually, stop.');
  else await decide(change==='current'?'this_meeting':'followup');
  if(change==='none')assert.equal(state.reads[1].historyDraft,draft);
  else assert.equal(state.reads.length,1);
  assert.equal(draft.signal.aborted,true);
});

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

for(const provider of [true,false])test('a prepared answer waits for the final AI decision, provider first '+provider,async t=>{
  const {input,state,bridge,decide,tick}=room(t);
  input('What did I correct?');
  state.candidate={kind:'recall',text:'The earlier wording.',sources:[]};
  bridge.prepare(new AbortController().signal);
  await tick();
  assert.equal(state.checks.length,1);
  assert.deepEqual(state.lines,[]);
  bridge.hear({type:'session.input_transcript.delta',delta:'?',start_ms:5500,end_ms:5501});
  const event={delegation:{id:'voice',target:'client'}};
  if(provider){
    state.decision={route:'this_meeting',move:'work'};
    await bridge.delegate(event);
  }
  await decide('this_meeting');
  await bridge.delegate(event);
  assert.deepEqual(state.lines,['The earlier wording.']);
  assert.equal(state.checks.length,1);
  assert.equal(state.reads.length,0);
});

for(const change of ['type','source','audience','input','late evidence','timeout','restricted','cancel','group','mute','no speech','lookup']){
  test('an early edit cannot bypass the normal checks: '+change,async t=>{
    const {input,state,bridge,decide,tick}=room(t);
    const assessment=new AbortController();
    input('Can you word that differently?');
    state.candidate={kind:'compose',text:'Unconfirmed.',sources:[]};
    bridge.prepare(assessment.signal);
    await tick();
    if(change==='type')state.candidate.kind='recall';
    if(change==='source')state.candidate.sources.push('private');
    if(change==='audience')state.revision='B';
    if(change==='input')input('Change the meaning.');
    if(change==='late evidence')state.excerpts='A delayed correction.';
    if(change==='timeout')assessment.abort();
    if(change==='restricted')state.candidate.text='restricted';
    if(change==='cancel')bridge.cancel();
    if(change==='group')state.direct=false;
    if(change==='mute')state.available=false;
    state.grant=true;
    if(change==='no speech')await decide('general','close');
    else if(change==='lookup')await decide('knowledge','work',{sources:['confluence']});
    else await decide('general','compose');
    const fallback=['type','source','input','late evidence','timeout','restricted'].includes(change);
    assert.deepEqual(state.lines,change==='lookup'?['Document answer.']:fallback?['The draft.']:[]);
    if(change==='input'||change==='cancel')assert.equal(state.checks[0].signal.aborted,true);
  });
}
test('explicitly restricted, muted, group and oversized turns never start an early read',async t=>{
  const {input,state,bridge,tick}=room(t);
  const prepare=()=>bridge.prepare(new AbortController().signal);
  input('restricted');prepare();
  input('Write this.');state.available=false;prepare();
  state.available=true;state.direct=false;prepare();
  state.direct=true;state.excerpts='x'.repeat(9000);prepare();
  await tick();
  assert.deepEqual(state.checks,[]);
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

for(const change of ['same','revoked','scope','cancel'])test('an automatic knowledge reply goes first and its source waits for the next permitted turn: '+change,async t=>{
  const {state,input,bridge}=room(t);
  state.grant=true;
  state.direct=false;
  let finish;
  state.answer=new Promise(resolve=>{finish=resolve;});
  input('Can you check the release notes?');
  state.decision={route:'knowledge',move:'work',focus:'current',sources:['github'],directed:true};
  bridge.classified(state.decision);
  t.mock.timers.tick(1);
  await new Promise(setImmediate);
  assert.equal(bridge.waitingForLine(),true);
  assert.equal(state.events,undefined);
  finish({text:'The change shipped.',sources:[{resource:'agency:github:42',documentId:'42'}]});
  await new Promise(setImmediate);
  assert.equal(bridge.waitingForLine(),false);
  assert.deepEqual(state.events.map(e=>e.content),['The change shipped.']);
  if(change==='revoked')state.grant=false;
  if(change==='scope')state.revision='other';
  if(change==='cancel')bridge.cancel();
  bridge.resume();bridge.resume();
  assert.deepEqual(state.events.slice(1).map(e=>e.content),change==='same'?['Verified sources for this answer: github.']:[]);
});

test('a native acknowledgment cannot stand in for the requested source check',async t=>{
  const {state,input,bridge,decide}=room(t);
  state.grant=true;
  state.direct=false;
  input('Does our handbook say who signs off?');
  bridge.delivered({delta:'I’ll check.'});
  await decide('knowledge','work',{focus:'current',sources:['confluence'],directed:true});
  await bridge.delegate({delegation:{target:'client',id:'late'}});
  assert.equal(state.reads.length,1);
  assert.deepEqual(state.lines,['Document answer.']);
});

test('an explicit verification starts without a second caption wait and shares the read with the voice provider',async t=>{
  const {state,input,bridge}=room(t);
  state.grant=true;
  state.direct=false;
  input('Could you double check that in the repository?');
  state.decision={route:'knowledge',move:'work',focus:'last',detail:'verify',sources:['github'],directed:true};
  bridge.classified(state.decision);
  t.mock.timers.tick(1);
  await new Promise(setImmediate);
  assert.equal(state.reads.length,1);
  await bridge.delegate({delegation:{id:'late',target:'client'}});
  assert.equal(state.reads.length,1);
});

test('only a directed group follow-up can recover a missed source request, once within scope',async t=>{
  const {input,bridge,state,decide}=room(t);
  state.direct=false;
  const request={sources:['github'],directed:true};
  input('Can you verify this?');await decide('followup','work',request);
  assert.equal(state.reads.length,0);
  state.grant=true;
  input('Could you check that?');await decide('knowledge','work',{...request,directed:false});
  assert.equal(state.reads.length,0);
  input('Would you double check that?');await decide('followup','work',request);
  await bridge.delegate({delegation:{target:'client',id:'late'}});
  assert.equal(state.reads.length,1);
  assert.equal(state.lines.length,1);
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
  for(const path of ['silence','transient','played','interrupted','disconnected']){
    let clock=0,calls=0;
    const floor=createVoiceFloor({current:()=>true,send(){},now:()=>clock});
    const pcm=v=>Buffer.alloc(960,v).toString('base64');
    floor.submitted('Checked',false,0,true,()=>calls++);
    if(path==='played')floor.output({type:'session.output_audio.delta',delta:pcm(7)});
    if(path==='transient')floor.input(pcm(7));
    if(path==='interrupted')for(let i=0;i<5;i++)floor.input(pcm(7));
    if(path==='disconnected')floor.reset();
    clock=2000;floor.input(pcm(0));assert.equal(calls,0);
    clock=3000;floor.input(pcm(0));clock+=4000;floor.input(pcm(0));
    assert.equal(calls,path==='silence'||path==='transient'?1:0);
  }
});

test('unresolved evidence follows a source switch and playback recovery never repeats a read',async t=>{
  const {state,input,decide}=room(t);
  state.grant=true;
  state.answer={text:'Which page are we checking?',sources:[]};
  input('Check the docs.');await decide('knowledge','work',{sources:['confluence']});
  const replay=state.recover;
  replay();
  assert.equal(state.reads.length,1);
  assert.equal(state.lines.length,2);
  state.grant=false;replay();
  assert.equal(state.lines.length,2);
  state.grant=true;
  input('And in the wiki?');await decide('knowledge','work',{sources:['wiki']});
  assert.equal(state.reads[1].history.at(-1).unresolved,state.answer.text);
  replay();
  assert.equal(state.lines.length,3);
  assert.equal(state.reads.length,2);
});
test('a missing subject can be clarified without searching or naming candidates',async t=>{
  const {state,bridge,input,decide}=room(t);
  state.grant=true;
  state.answer={text:'Which repository?',sources:[]};
  input('Check the code');await decide('knowledge','work',{sources:['github']});
  assert.deepEqual(bridge.context().unresolved,[{request:'Check the code',reply:state.answer.text}]);
  input('And who approved this?');
  state.decision={route:'knowledge',move:'work',focus:'last',detail:'verify',clarify:'Which change was up for approval?',sources:[]};
  bridge.classified(state.decision);
  // No additional settle timer once the model has asked for clarification.
  await new Promise(setImmediate);
  assert.equal(state.reads.length,1);
  assert.equal(state.lines.at(-1),'Which change was up for approval?');
  assert.deepEqual(bridge.context().unresolved.map(t=>t.request),['Check the code','And who approved this?']);
  state.grant=false;
  assert.equal(bridge.context().unresolved,undefined);
  state.grant=true;
  state.answer={text:'The review team.',sources:[{resource:'guide',documentId:'page'}]};
  input('I mean the website launch process');await decide('knowledge','work',{sources:['confluence']});
  assert.equal(state.reads.length,2);
  assert.equal(bridge.context().unresolved,undefined);
  state.revision='other';
  assert.equal(bridge.context().unresolved,undefined);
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

for(const move of ['work','chat'])for(const answered of [false,true])test('general '+move+' stays out of records, answered='+answered,async t=>{
  const {state,input,bridge}=room(t,null,async()=>({move,route:'general',sources:[]}));
  state.grant=true;
  input(move==='work'?'How would you explain a dependency?':'What have you been up to?');
  if(answered)bridge.delivered({delta:'Happy to be here.'});
  for(const id of ['first','late'])await bridge.delegate({delegation:{target:'client',id}});
  assert.equal(state.reads.length+state.checks.length,0);
  assert.equal(state.lines.length,answered?0:1);
  assert.equal(bridge.waitingForLine(),false);
});

test('a provider waiting for a checked lookup gets one complete line without restarting speech',async t=>{
  const heard=[];
  const {state,input,bridge}=room(t,(text,id)=>heard.push([text,id]),async()=>state.decision);
  state.grant=true;
  state.decision={route:'knowledge',move:'work',sources:['confluence']};
  input('Who signs off?');
  await bridge.delegate({delegation:{target:'client',id:'request'}});
  await bridge.delegate({delegation:{target:'client',id:'duplicate'}});
  assert.deepEqual(heard,[]);
  assert.equal(state.reads.length,1);
  assert.deepEqual(state.lines,['Document answer.']);
});

test('automatic document responses do not force a restart and discussion cannot replay after access changes',async t=>{
  const heard=[];
  const {input,state,decide}=room(t,(text,id)=>heard.push([text,id]));
  input('Help me say that.');await decide('general','compose');
  assert.deepEqual(heard,[['The draft.',null]]);
  state.revision='B';state.recover();
  assert.equal(heard.length,1);
  state.grant=true;
  input('What does the handbook say?');await decide('knowledge','work',{sources:['confluence']});
  assert.equal(heard.length,1);
  assert.deepEqual(state.lines,['Document answer.']);
});

test('a new decision after historical recall stays in the room, then a question checks the current conversation',async t=>{
  const {input,bridge,state,decide}=room(t);
  state.grant=true;
  state.answer={text:'The earlier decision was west.',sources:[{resource:'meeting',documentId:'one'}],briefTurn:{route:'history'}};
  input('Which route did we decide on last week?');
  await decide('history');
  input('For this trip, we chose the east route.');
  await decide('general','listen',{focus:'current',sources:[]});
  await bridge.delegate({delegation:{target:'client',id:'update'}});
  assert.equal(state.reads.length,1);
  assert.equal(state.checks.length,0);
  bridge.delivered({delta:'East for this trip.'});
  state.excerpts='For this trip, we chose the east route.';
  input('And what did we decide here?');
  await decide('this_meeting','recall',{focus:'conversation',invited:true});
  assert.equal(state.reads.length,1);
  assert.equal(state.checks.length,1);
  assert.equal(state.checks[0].excerpts,state.excerpts);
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

test('only complete, reviewed and eligible previews can be reused',async()=>{
  const run=async(overrides={},stop_reason='end_turn')=>answerDiscussion('Reword this.','',[],AbortSignal.timeout(1000),
    s=>s.includes('protected'),{preview:true},async(url,body)=>{
      assert.ok(body.output_config.format.schema.required.includes('kind'));
      assert.equal(body.tools,undefined);
      const result={kind:'compose',line:'Still pending.',draft:'Still pending.',unsupported:[],...overrides};
      return {data:{stop_reason,content:[{type:'text',text:JSON.stringify(result)}]}};
    });
  assert.deepEqual(await run(),{kind:'compose',text:'Still pending.',sources:[]});
  for(const changes of [{kind:'skip'},{unsupported:['promise']},{draft:''},{line:'protected'},{line:''}]){
    assert.equal((await run(changes)).kind,undefined);
  }
  assert.equal((await run({},'max_tokens')).kind,undefined);
  const change={draft:"Still pending, we'll deliver soon.",unsupported:["we'll deliver soon"]};
  assert.equal((await run(change)).text,'Still pending.');
  assert.equal((await run({...change,line:'Still pending, expect it soon.'})).kind,undefined);
  assert.equal((await run({...change,line:change.draft})).kind,undefined);
  assert.equal((await run({...change,kind:'recall'})).kind,undefined);
  assert.equal((await run({...change,unsupported:['pending','pending']})).kind,undefined);
});

test('a change in access before the scheduled preview prevents any request',async t=>{
  const {input,state,bridge,tick}=room(t);
  input('What did I say?');
  bridge.prepare(new AbortController().signal);
  state.revision='B';
  await tick();
  assert.deepEqual(state.checks,[]);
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
