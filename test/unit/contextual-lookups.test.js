'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {voiceLookup}=require('../../src/surfaces/meeting/live-lookup');
const {answerKnowledge}=require('../../src/runtime/knowledge-answer');
const {createMeetingAppraisal}=require('../../src/runtime/brain/meeting-appraisal');
const {setTimeout:delay}=require('node:timers/promises');

test('a broad update and a named follow-up work even without provider delegation or a prior citation',async t=>{
  const reads=[];
  let decision;
  const bridge=voiceLookup({bot:'qa',direct:true,scopeNow:()=>({workspace:'staff',revision:1}),available:()=>true,logger:{},send(){},
    appraisal:()=>decision,store:{update:async()=>({changed:true})},references:async()=>{},
    answer:async o=>{reads.push(o);return {text:'I need a bit more context.',sources:[]};}});
  t.after(bridge.cancel);
  for(const [i,route] of ['roundup','followup','brief'].entries()){
    bridge.resume();
    const delta=['Anything happening across clients?','How about Oak?','Can you catch me up on Birch?'][i];
    bridge.hear({type:'session.input_transcript.delta',delta,start_ms:i*4500,end_ms:i*4500+500});
    decision={route,move:'work',detail:'overview',focus:'current',sources:[]};
    bridge.classified(decision,delta);
    await delay(10);
    await bridge.delegate({delegation:{target:'client',id:'duplicate'+i}});
    assert.equal(reads.length,i+1);
    assert.equal(reads[i].question,delta);
  }
  assert.equal(reads[0].roundup,true);
  assert.ok(!reads[2].roundup);
});

test('agency highlights cite a current project, avoid repeats, and recheck the audience',async()=>{
  const {spokenRoundup}=require('../../src/runtime/brain/agency-delivery');
  let scope;
  const rows=['A','B','C','D','E'].map(name=>({value:{client:name,name,sections:[{
    type:name==='D'?'meeting':'teamwork',title:name,key:name,text:name,url:'https://example.org/'+name,at:Date.now()
  }]}}));
  const opts={store:{scan:async()=>rows},signal:new AbortController().signal,financial:v=>v==='C',
    briefs:{read:async(id,b)=>id==='B'?null:b},history:[{roundup:true,briefTurn:{client:'E'}}],
    scopeNow:()=>scope,question:'Any client news?',synthesize:async(_,pages)=>{
      assert.deepEqual(pages.map(p=>p.key),['A']);
      return {text:'A is in review.',refs:[0]};
    }};
  scope={revision:1};
  assert.deepEqual((await spokenRoundup(opts)).sources,[]);
  scope={workspace:'agency',revision:2};
  const answer=await spokenRoundup(opts);
  assert.equal(answer.briefTurn.client,'A');
  assert.equal(answer.sources[0].url,'https://example.org/A');
  assert.deepEqual((await spokenRoundup({...opts,synthesize:async()=>{scope=null;return {refs:[0],text:'A'};}})).sources,[]);
});

test('an audio tail after the last caption can finish the same directed question only once',async()=>{
  for(const mode of ['tail','fresh','changed','aside','delivered']){
    const reads=[];
    const decision={move:mode==='aside'?'pause':'work',directed:true,focus:'current',route:'knowledge',detail:'verify',sources:['teamwork']};
    const question='Can you compare this with Teamwork?';
    const bridge=voiceLookup({bot:'qa',scopeNow:()=>({revision:1}),available:()=>true,logger:{},send(){},
      appraisal:()=>decision,store:{update:async()=>({changed:true})},references:async()=>{},
      answer:async({question})=>{reads.push(question);return {text:'Checked',sources:[]};}});
    bridge.hear({type:'session.input_transcript.delta',delta:question,start_ms:0,end_ms:1500});
    if(mode==='delivered')await bridge.delegate({delegation:{id:'before',target:'client'}});
    bridge.resume(mode==='fresh');
    await bridge.delegate({delegation:{id:'stale',target:'client'}});
    assert.equal(reads.length,mode==='delivered'?1:0);
    bridge.classified(decision,mode==='changed'?'A different question':question);
    await delay(12);
    assert.equal(reads.length,['tail','delivered'].includes(mode)?1:0,mode);
    bridge.cancel();
  }
});

test('a self-contained repeat gets fresh evidence, a dependent question keeps its subject',async()=>{
  const history=['earlier summary',{question:'What does Oak make?',answer:'Earlier reply',sources:[['wiki','index.md']]}];
  for (const focus of ['current','last']){
    const f=fixture();
    let received;
    const result=await answerKnowledge({...f.base,history,appraisal:{route:'knowledge',focus},
      question:focus==='current'?'What does Oak make?':'Where?',post:async(_,body)=>{
        received=JSON.parse(body.messages[0].content);
        return {data:{content:[{type:'text',text:JSON.stringify({kind:'unavailable',citations:[],answer:'Unknown.'})}]}};
      }});
    assert.deepEqual(received.priorConversation,focus==='current'?[]:[{question:history.at(-1).question}]);
  }
});

test('early lookups for participant-filtered staff invitations require a known solo caller',()=>{
  const {singleCaller}=require('../../src/surfaces/meeting/participant-audio');
  const m={origin:{direct:true},mode:'conversation'};
  const roster=new Map([['1',{present:true,human:true}]]);
  assert.equal(singleCaller(m,roster),false);
  roster.fromAdmission=true;
  assert.equal(singleCaller(m,roster),true);
  for (const patch of [{origin:{direct:false}},{origin:{direct:true,calendar:true}},{mode:'listen'}])
    assert.equal(singleCaller({...m,...patch},roster),false);
  roster.set('2',{present:true,human:false});
  assert.equal(singleCaller(m,roster),false);
  roster.get('1').present=false;
  assert.equal(singleCaller(m,roster),false);
  roster.get('2').human=true;
  roster.uncertain=true;
  assert.equal(singleCaller(m,roster),false);
});

test('delegated read with no final assessment supplies only verified system names to voice',async()=>{
  const sent=[],sources=[{resource:'agency:teamwork:12',documentId:'12',title:'Task 123',url:'https://example.org/task'}];
  const bridge=voiceLookup({bot:'qa',scopeNow:()=>({revision:'v',catalog:{ignored:{type:'wiki'}}}),
    store:{update:async()=>({changed:true})},appraisal:()=>null,resolve:async()=>null,logger:{},
    available:()=>true,send:event=>sent.push(event.content),references:async links=>assert.deepEqual(links,sources),
    answer:async({decision})=>({text:'The design is ready.',sources})});
  bridge.hear({type:'session.input_transcript.delta',delta:'What is happening?',start_ms:0,end_ms:100});
  await bridge.delegate({delegation:{id:'provider',target:'client'}});
  assert.equal(sent.at(-1),'The design is ready.');
  assert.doesNotMatch(sent.join(' '),/teamwork/);
  bridge.resume();
  assert.match(sent.join(' '),/teamwork/);
  assert.doesNotMatch(sent.join(' '),/wiki|123|https:/);
});

test('a checked brief precedes its source cue and routing time counts toward slow-read progress',async t=>{
  t.mock.timers.enable({apis:['setTimeout','Date'],now:10000});
  const tick=async ms=>{t.mock.timers.tick(ms);await new Promise(setImmediate);};
  for(const ms of [90,1100]){
    const sent=[];
    const bridge=voiceLookup({bot:'brief',available:()=>true,scopeNow:()=>({revision:'r'}),logger:{},
      store:{update:async()=>({changed:true})},send:e=>sent.push(e.content),references:async()=>{},
      answer:async()=>{
        await new Promise(resolve=>setTimeout(resolve,ms));
        return {text:'Ready.',briefTurn:{client:'Oak'},sources:[{resource:'agency:teamwork:12',title:'Private project'}]};
      }});
    bridge.hear({type:'session.input_transcript.delta',delta:'Update?',start_ms:0,end_ms:500});
    await tick(1200);
    const read=bridge.delegate({delegation:{id:'provider',target:'client'}});
    await tick(0);await tick(ms);await read;
    assert.equal(sent.at(-1),'Ready.');
    bridge.resume();
    assert.deepEqual(sent.filter(Boolean),[...(ms===90?[]:['Let me check that for you.']),
      'Ready.','Verified sources for this answer: teamwork.']);
    bridge.cancel();
  }
});
test('a fast re-read of a citation avoids a second progress cue, a slow one still gets one',async t=>{
  t.mock.timers.enable({apis:['setTimeout','Date'],now:5000});
  const tick=async ms=>{t.mock.timers.tick(ms);await new Promise(setImmediate);};
  const lines=[],reads=[],links=[];
  let decision,ms;
  const bridge=voiceLookup({bot:'room',direct:true,available:()=>true,scopeNow:()=>({revision:'r'}),
    appraisal:()=>decision,logger:{},store:{update:async()=>({changed:true})},
    send:e=>{if(e.type==='session.commentary.append')lines.push(e.content);},
    references:async sources=>links.push(sources),answer:async({question})=>{
      reads.push(question);await new Promise(resolve=>setTimeout(resolve,ms));
      return {text:'The editor.',sources:[{resource:'doc',documentId:'record'}]};
    }});
  t.after(bridge.cancel);
  for(const [i,duration] of [2500,1650,2500].entries()){
    decision={route:i?'followup':'knowledge',move:'work',focus:i?'last':'current'};
    ms=duration;
    bridge.resume();
    bridge.hear({type:'session.input_transcript.delta',delta:'Who handles this?',start_ms:i*9000,end_ms:i*9000+900});
    await tick(1550);
    const read=bridge.delegate({delegation:{id:String(i),target:'client'}});
    await tick(0);await tick(ms);await read;
  }
  assert.equal(reads.length,3);assert.equal(links.length,3);
  assert.deepEqual(lines,['Let me check that for you.','The editor.','The editor.','Let me check that for you.','The editor.']);
});

test('a verification after an uncited clarification lets the answer beat progress, but a slow read still speaks once',async t=>{
  t.mock.timers.enable({apis:['setTimeout','Date'],now:5000});
  const tick=async ms=>{t.mock.timers.tick(ms);await new Promise(setImmediate);};
  const lines=[];
  let decision,ms;
  const live=voiceLookup({bot:'verify',available:()=>true,scopeNow:()=>({revision:'r'}),logger:{},
    store:{update:async()=>({changed:true})},appraisal:()=>decision,references:async()=>{},
    send:e=>{if(e.type==='session.commentary.append')lines.push(e.content);},
    answer:async()=>{
      await new Promise(resolve=>setTimeout(resolve,ms));
      return {text:ms?'The editor.':'Which project?',sources:ms?[{resource:'doc',documentId:'one'}]:[]};
    }});
  t.after(live.cancel);
  for(const [i,duration] of [0,1900,3200].entries()){
    decision={route:'knowledge',move:'work',focus:i?'last':'current',detail:i?'verify':'ordinary'};
    ms=duration;
    live.resume();
    live.hear({type:'session.input_transcript.delta',delta:'Could you check?',start_ms:i*8000,end_ms:i*8000+900});
    await tick(1100);
    const read=live.delegate({delegation:{id:String(i),target:'client'}});
    await tick(0);await tick(duration);await read;
  }
  assert.deepEqual(lines,['Which project?','The editor.','Let me check that for you.','The editor.']);
});

test('native speech replaces optional progress only for that turn, keeping the answer and links',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const tick=async ms=>{t.mock.timers.tick(ms);await new Promise(setImmediate);};
  const sent=[],links=[];
  const live=voiceLookup({bot:'native',available:()=>true,scopeNow:()=>({revision:'r'}),logger:{},
    store:{update:async()=>({changed:true})},references:async sources=>links.push(sources),
    send:e=>{if(e.type==='session.commentary.append')sent.push(e.content);},
    answer:async()=>{await new Promise(resolve=>setTimeout(resolve,3000));
      return {text:'The curator.',sources:[{resource:'guide',documentId:'page'}]};}});
  t.after(live.cancel);
  for(const [i,delta] of ['I can check.', '   '].entries()){
    live.hear({type:'session.input_transcript.delta',delta:'Who reviews?',start_ms:i*5000,end_ms:i*5000+500});
    const read=live.delegate({delegation:{id:String(i),target:'client'}});
    await tick(0);
    live.delivered({delta});
    await tick(3000);await read;
  }
  assert.deepEqual(sent,['The curator.','Let me check that for you.','The curator.']);
  assert.equal(links.length,2);
});
test('silence cannot replace a live check and delayed captions can still complete the utterance', async()=>{
  let finish;
  const sent=[];
  const live=voiceLookup({bot:'gap',available:()=>true,scopeNow:()=>({revision:'r'}),logger:{},
    store:{update:async()=>({changed:true})},send:event=>sent.push(event.content),
    answer:()=>new Promise(resolve=>{finish=resolve;})});
  live.resume();
  live.hear({type:'session.input_transcript.delta',delta:'Who reviews?',start_ms:0,end_ms:500});
  const read=live.delegate({delegation:{id:'a',target:'client'}});
  await new Promise(setImmediate);
  assert.equal(live.acceptsCaption({start_ms:510}),true);
  assert.equal(live.acceptsCaption({start_ms:2600}),false);
  finish({text:'The curator.',sources:[]});
  await read;
  assert.equal(sent.at(-1),'The curator.');
  assert.equal(live.acceptsCaption({start_ms:2800}),false);
  live.resume();
  assert.equal(live.acceptsCaption({start_ms:3000}),true);
  live.cancel();
});
test('a heard progress cue cannot retire the actual answer, but new speech or playback does',async t=>{
  t.mock.timers.enable({apis:['setTimeout','Date'],now:10000});
  for(const next of ['silence','answer','interrupt']){
    let finish,recover;
    const replayed=[];
    const bridge=voiceLookup({bot:'read',direct:true,available:()=>true,scopeNow:()=>({revision:'r'}),logger:{},
      store:{update:async()=>({changed:true})},appraisal:()=>({route:'brief',move:'work'}),send(){},
      dictate:line=>replayed.push(line),onSubmitted:(line,mismatch,start,compose,retry)=>{recover=retry;},
      answer:()=>new Promise(resolve=>{finish=resolve;})});
    bridge.hear({type:'session.input_transcript.delta',delta:'Update on Oak?',start_ms:0,end_ms:500});
    const read=bridge.delegate({delegation:{id:'read',target:'client'}});
    await new Promise(setImmediate);
    t.mock.timers.tick(2200);
    assert.ok(bridge.progress());
    bridge.delivered({delta:'Let me check that.'});
    finish({text:'Design is in review.',sources:[]});
    await read;
    if(next==='answer')bridge.delivered({delta:'Design'});
    if(next==='interrupt')bridge.resume();
    recover();
    assert.deepEqual(replayed,next==='silence'?['Design is in review.']:[]);
    bridge.cancel();
  }
});

test('quick transcript checks skip progress even after routing, slow ones still acknowledge once',async t=>{
  t.mock.timers.enable({apis:['setTimeout','Date'],now:10000});
  const tick=async ms=>{t.mock.timers.tick(ms);await new Promise(setImmediate);};
  for(const ms of [1100,3000]){
    const sent=[];
    const live=voiceLookup({bot:'discussion',direct:true,scopeNow:()=>({revision:'r'}),available:()=>true,
      store:{update:async()=>({changed:true})},appraisal:()=>({route:'this_meeting'}),logger:{},
      send:e=>{if(e.type==='session.commentary.append')sent.push(e.content);},
      discussion:()=>'Pat spoke.',recap:async()=>{await new Promise(resolve=>setTimeout(resolve,ms));
        return {text:'Pat.',sources:[]};}});
    live.hear({type:'session.input_transcript.delta',delta:'Who spoke?',start_ms:0,end_ms:500});
    await tick(1800);
    const read=live.delegate({delegation:{id:'check',target:'client'}});
    await tick(0);await tick(ms);await read;
    assert.deepEqual(sent,ms===1100?['Pat.']:['Let me check that for you.','Pat.']);
    live.cancel();
  }
});
test('the final pause credits elapsed caption stability and a late correction resets it',async t=>{
  t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});
  const calls=[];
  const app=createMeetingAppraisal({acoustic:true,captionMs:300,now:Date.now,available:()=>true,
    publish(){},classify:async({turn})=>{calls.push(turn);}});
  t.after(app.reset);
  for(const correction of [false,true]){
    app.resume(true);
    app.hear({delta:'Check Oak',start_ms:0,end_ms:100});
    app.pause(false);
    t.mock.timers.tick(280);
    app.pause(true);
    if(correction)app.hear({delta:' Lantern',start_ms:100,end_ms:180});
    t.mock.timers.tick(19);
    assert.equal(calls.length,Number(correction));
    t.mock.timers.tick(correction?281:1);
    assert.equal(calls.at(-1),correction?'Check Oak Lantern':'Check Oak');
  }
  assert.equal(calls.length,2);
});
test('acoustic interruption stops a pending delegation before revised words arrive',async()=>{
  const sent=[],questions=[];
  let finish,entered;
  const ready=new Promise(resolve=>{entered=resolve;});
  const live=voiceLookup({bot:'pause',store:{update:async()=>({changed:true})},available:()=>true,
    logger:{},scopeNow:()=>({revision:'r'}),references:async()=>sent.push('links'),
    send:e=>sent.push(e.type),answer:async({question})=>{
      questions.push(question);
      if(questions.length>1)return {text:'Latest.',sources:[{resource:'shared',documentId:'page'}]};
      entered();return new Promise(r=>{finish=r;});
    }});
  const hear=(delta,start_ms)=>live.hear({type:'session.input_transcript.delta',delta,start_ms,end_ms:start_ms+500});
  const request=id=>live.delegate({delegation:{target:'client',id}});
  hear('Who reviews?',0);
  const read=request('one');
  await ready;
  live.resume();
  hear('   ',500);hear('?',1000);
  await request('late');
  finish({text:'Superseded.',sources:[{resource:'shared',documentId:'page'}]});
  await read;
  assert.deepEqual(sent,['session.thinking.append']);
  live.cancel();
  await request('cancelled');
  hear('When is the review?',4000);
  await request('late');
  await request('new');
  assert.deepEqual(questions,['Who reviews?','When is the review?']);
  assert.deepEqual(sent,['session.thinking.append','session.thinking.append','session.commentary.append','links']);
});
test('rolling ASR after the acoustic pause leaves capacity for the next direct questions',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const tick=async ms=>{t.mock.timers.tick(ms);await new Promise(setImmediate);};
  const classified=[];
  const app=createMeetingAppraisal({acoustic:true,settleMs:65,captionMs:420,available:()=>true,publish(){},
    classify:async({turn})=>{classified.push(turn);return {move:'work',event:'routine',issueIndex:-1,
      focus:'current',initiative:false,route:'brief',detail:'overview'};}});
  let ms=0;
  const speak=delta=>app.hear({delta,start_ms:ms,end_ms:ms+=200});
  for(let i=0;i<8;i++){
    app.resume(true);speak('Can you give me');app.pause(false);
    await tick(550);speak(' a status');await tick(200);speak(' update');
    await tick(200);speak(' on');app.pause(true);await tick(200);speak(' Oak');
    if(i%2===0)speak('?');
    await tick(i%2===0?65:420);
    assert.equal(classified.length,i+1);
    assert.match(classified[i],/update on Oak/);
  }
  app.reset();
});

test('a referenced detail from a Confluence answer survives a recall assessment and unrelated history',async()=>{
  const prior={organization:true,question:'How do we open the science fair?',answer:'Prepare a deck.',sources:[['guide','record']]};
  const history=['old unrelated summary',{question:'Unrelated',sources:[['old','private']]},prior];
  for(const kind of ['recall','work'])for(const route of ['followup','knowledge']){
    const f=fixture();
    const reply=await answerKnowledge({...f.base,history,appraisal:{kind,route,focus:'last'},question:'Who makes that deck?',
      lookup:async(_,args)=>({...args,source:'confluence',title:'Science fair guide',content:'The curator prepares the deck.'}),
      post:async(_,body)=>{
        const input=JSON.parse(body.messages[0].content);
        assert.deepEqual(input.priorConversation,[prior]);
        assert.equal(input.recentPages[0].resource,'guide');
        assert.doesNotMatch(JSON.stringify(input),/Unrelated|private/);
        return {data:{content:[{type:'text',text:JSON.stringify({kind:'fact',answer:'The curator.',citations:[1]})}]}};
      }});
    assert.equal(reply.sources[0].resource,'guide');
  }
});

function fixture(){
  const catalog={
    work:{type:'fleet',title:'Latest run',clientName:'Oak'},
    wiki:{type:'wiki',title:'Oak notes',clientName:'Oak',briefingPages:['index.md']},
    guide:{type:'confluence',title:'Agency kickoff',pageId:'1'}
  };
  const state={revision:'start',resources:Object.keys(catalog),catalog};
  const reads=[],messages=[],sent=[];
  const lookup=async(_,args)=>{
    reads.push(args);
    if(args.search){
      if(state.revoke)state.revision='changed';
      return ['index.md','AGENTS.md','release.md'].map(documentId=>({documentId}));
    }
    const content={'record':'A form issue blocked launch.','index.md':'Read the release checklist for the resolution.',
      'release.md':'The form was fixed. Morgan checks the confirmation on Friday.'}[args.documentId];
    return {...args,source:catalog[args.resource].type,title:args.documentId,content,url:'https://example.org/'+args.documentId};
  };
  const post=async(_,body)=>{
    messages.push(JSON.parse(body.messages.at(-1).content));
    const result=messages.length===1?
      {search:'release checklist',kind:'unavailable',answer:'I will check.',citations:[]}:
      {kind:'fact',answer:'Morgan checks the confirmation on Friday.',citations:[1,3]};
    return {data:{content:[{type:'text',text:JSON.stringify(result)}]}};
  };
  const base={scopeNow:()=>state,lookup,financial:()=>false,post};
  const bridge=voiceLookup({bot:'qa',store:{update:async()=>({changed:true})},references:async()=>{},
    scopeNow:base.scopeNow,appraisal:()=>state.decision,resolve:()=>state.resolve?.(),
    send:event=>{if(event.type==='session.commentary.append')sent.push(event.content);},
    direct:true,available:()=>true,logger:{},settleMs:5,answer:options=>answerKnowledge({...options,...base})});
  const hear=(delta,start_ms=0)=>bridge.hear({type:'session.input_transcript.delta',delta,start_ms,end_ms:start_ms+500});
  const delegate=id=>bridge.delegate({delegation:{id,target:'client'}});
  return {state,reads,bridge,hear,delegate,sent,messages,base};
}
test('an unavailable spoken lookup ends cleanly without naming an unrelated project or promising more work',async()=>{
  const f=fixture();
  const post=async()=>({data:{content:[{type:'text',text:JSON.stringify({
    kind:'unavailable',answer:'I only saw Oak. I will keep looking.',citations:[]
  })}]}});
  const result=await answerKnowledge({...f.base,post,question:"What is Birch best known for?",spoken:true,decision:{route:'knowledge'}});
  assert.deepEqual(result.sources,[]);
  assert.doesNotMatch(result.text,/Oak|keep looking/);
  assert.match(result.text,/shared with this call/);
  assert.doesNotMatch(result.text,/Slack DM/);
});
test('a roundup follows a wiki lead in the first turn and rechecks the same evidence for a citation',async()=>{
  const f=fixture();
  f.state.decision={move:'work',route:'roundup',detail:'overview'};
  f.hear('Bring me up to speed.');
  await f.delegate('one');
  assert.deepEqual(f.sent,['Morgan checks the confirmation on Friday.']);
  assert.equal(f.messages[0].recentPages[0].resource,'work');
  assert.deepEqual(f.messages[0].supportingPages,[]);
  assert.equal(f.messages[1].additionalPages.at(-1).documentId,'release.md');
  assert.equal(f.reads.filter(a=>a.search).length,1);
  assert.ok(f.reads.every(a=>a.resource!=='guide' && a.documentId!=='AGENTS.md'));
  f.bridge.delivered({delta:f.sent[0]});
  assert.equal(f.bridge.context().lastReply,f.sent[0]);
  f.state.decision={move:'work',route:'followup',detail:'citation',sources:[]};
  f.hear('And your evidence?',4000);
  await f.delegate('two');
  assert.equal(f.reads.filter(a=>a.documentId==='release.md').length,2);
  assert.match(f.sent[1],/Oak notes/);
  f.state.revision='other';
  assert.equal(f.bridge.context().lastReply,undefined);
  assert.equal(f.bridge.context().previousQuestion,undefined);
});
test('an intervening conversational reply cannot trigger a second answer from stale sources',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const tick=async()=>{t.mock.timers.tick(50);await new Promise(setImmediate);};
  let decision,revision='same';
  const reads=[],sent=[],links=[];
  const bridge=voiceLookup({bot:'conversation',direct:true,available:()=>true,scopeNow:()=>({revision}),
    appraisal:()=>decision,settleMs:5,logger:{},store:{update:async()=>({changed:true})},
    send:e=>{if(e.type==='session.commentary.append')sent.push(e.content);},
    references:async pages=>links.push(pages),
    answer:async({history})=>{
      reads.push(history.map(row=>row.question));
      return {text:'A project answer.',briefTurn:{client:'Oak'},sources:[{resource:'shared',documentId:'doc'}]};
    }});
  t.after(bridge.cancel);
  const hear=(delta,start_ms)=>bridge.hear({type:'session.input_transcript.delta',delta,start_ms,end_ms:start_ms+100});
  async function classify(route,focus){
    decision={move:'work',route,focus,detail:'ordinary'};
    bridge.classified(decision);
    await tick();
  }
  hear('Update on Oak?',0);await classify('brief','current');
  bridge.delivered({delta:sent[0]});
  hear('Where did you see that?',5000);await classify('followup','last');
  bridge.delivered({delta:sent[1]});
  hear('What is two plus five?',10000);await classify('general','current');
  bridge.delivered({delta:'Seven.'});
  hear('What is',15000);hear(' double that',15200);hear('?',15300);
  bridge.delivered({delta:'Fourteen.'});
  assert.deepEqual(bridge.context(),{topic:undefined,previousQuestion:'What is two plus five?',lastReply:'Seven.'});
  await classify('followup','last');
  assert.deepEqual(reads,[[],['Update on Oak?']]);
  assert.equal(links.length,2);
  assert.equal(sent.length,2);
  hear('Back to the project, when is it due?',20000);await classify('followup','conversation');
  assert.deepEqual(reads[2],['Update on Oak?','Where did you see that?']);
  assert.equal(links.length,3);
  revision='changed';
  assert.equal(bridge.context().previousQuestion,undefined);
  assert.equal(bridge.context().lastReply,undefined);
});
test('a changed audience during wiki expansion blocks page reads and delivery',async()=>{
  const f=fixture();
  f.state.revoke=true;
  f.state.decision={route:'roundup',move:'work'};
  f.hear('Anything to share?');
  await f.delegate('one');
  assert.deepEqual(f.sent,[]);
  assert.ok(!f.reads.some(a=>a.documentId==='release.md'));
});
test('a second update stays primary during verification even when another wiki page loads first',async()=>{
  const f=fixture();
  let attempts=0;
  const result=await answerKnowledge({...f.base,spoken:true,roundup:true,
    history:[{roundup:true,sources:[['work','record']],question:'Another update?',answer:'A form issue blocked launch.'}],
    question:'Would you double check?',decision:{route:'followup',detail:'verify'},
    post:async(_,body)=>{
      const input=JSON.parse(body.messages[0].content);
      assert.deepEqual(input.recentPages.map(p=>p.resource),['work']);
      assert.equal(input.supportingPages[0].resource,'wiki');
      const answer=attempts++ ? {answer:'A form issue blocked launch.',citations:[1]} :
        {answer:'An unrelated checklist exists.',citations:[2]};
      return {data:{content:[{type:'text',text:JSON.stringify({...answer,kind:'fact'})}]}};
    }});
  assert.equal(attempts,2);
  assert.equal(result.sources[0].resource,'work');
  assert.match(result.text,/form issue/);
});
test('a social turn or an unclassified caption cannot start a lookup by mentioning a system',async()=>{
  const f=fixture();
  f.hear('Look it up in our Confluence.');
  await delay(15);
  f.state.decision={route:'general',move:'chat'};
  f.bridge.classified(f.state.decision);
  await delay(15);
  assert.deepEqual(f.reads,[]);
  assert.deepEqual(f.sent,[]);
});
test('a provider delegation and the end of speech share a single in-flight decision',async()=>{
  let count=0;
  const app=createMeetingAppraisal({available:()=>true,publish:()=>{},settleMs:1,classify:async()=>{
    count++;
    await delay(15);
    return {move:'work',event:'routine',focus:'current',initiative:false,issueIndex:-1,route:'roundup'};
  }});
  app.hear({delta:'Any news?',start_ms:0,end_ms:900});
  const [a,b]=await Promise.all([app.resolve(),app.resolve()]);
  assert.equal(a.route,'roundup');
  assert.equal(b,a);
  assert.equal(count,1);
  app.reset();
});
test('a superseded voice decision cannot deliver or read a page',async()=>{
  const f=fixture();
  let finish;
  f.state.resolve=()=>new Promise(resolve=>{finish=resolve;});
  f.hear('Anything happening?');
  const pending=f.delegate('one');
  f.hear('Never mind.',4000);
  finish({route:'roundup',move:'work'});
  await pending;
  assert.deepEqual(f.sent,[]);
  assert.deepEqual(f.reads,[]);
});

test('a spoken question with one fixed grant needs a single authorized read and synthesis',async()=>{
  const {knowledgeService}=require('../../src/runtime/knowledge-service');
  const page={type:'confluence',title:'Runbook',transport:'mcp',cloudId:'tenant',spaceId:'22',pageId:'13',link:'https://agency.example/13'};
  const scope={revision:1,catalog:{guide:page,other:{...page,pageId:'14'}},resources:['guide']};
  const reads=[];
  const lookup=knowledgeService({financial:()=>false,callKnowledgeTool:async(source,tool,args)=>{
    reads.push([source,tool,args.pageId]);
    return {structuredContent:{status:'current',id:args.pageId,spaceId:'22',title:'Runbook',body:'Morgan checks the brief.'}};
  }});
  let calls=0;
  const input={spoken:true,question:'Who handles this step?',scopeNow:()=>scope,financial:()=>false,lookup,
    post:async(_,body)=>{
      calls++;
      assert.equal(body.tools,undefined);
      const {recentPages}=JSON.parse(body.messages[0].content);
      assert.deepEqual(recentPages.map(p=>p.content),['Morgan checks the brief.']);
      return {data:{content:[{type:'text',text:'{"answer":"Morgan.","citations":[1],"kind":"fact"}'}]}};
    }};
  const result=await answerKnowledge(input);
  assert.equal(calls,1);
  assert.deepEqual(reads,[['confluence','getConfluencePage','13']]);
  assert.equal(result.sources[0].resource,'guide');
  await assert.rejects(answerKnowledge({...input,lookup:async(...args)=>{
    const value=await lookup(...args);
    scope.revision++;
    return value;
  }}),/Access changed/);
  assert.equal(calls,1);
});

test('a single searchable site still uses authorized search and reads distinct pages once',async()=>{
  const catalog={docs:{type:'confluence',title:'Agency',entireSite:true}};
  const scope={revision:1,catalog,resources:['docs']}, reads=[];
  await answerKnowledge({spoken:true,question:'Walk me through that process.',scopeNow:()=>scope,financial:()=>false,
    lookup:async(_,args)=>{
      reads.push(args.search || args.documentId);
      if(args.search)return ['101','101','102','103'].map(documentId=>({documentId}));
      return {...args,content:'Read the brief.',title:'Guide'};
    },
    post:async(_,body)=>{
      if(body.messages.length===1){
        assert.ok(body.tools);
        assert.deepEqual(reads,[]);
        return {data:{content:[{type:'tool_use',id:'a',name:'knowledge_search',input:{resource:'docs',search:'brief'}}]}};
      }
      return {data:{content:[{type:'text',text:'{"answer":"Read the brief.","citations":[1],"kind":"fact"}'}]}};
    }});
  assert.deepEqual(reads,['brief','101','102','103']);
});

test('only the delivered portion of a long spoken answer is compared with its citation',async()=>{
  const scope={revision:1,resources:['doc'],catalog:{doc:{type:'confluence',pageId:'2'}}};
  const answer='Morgan reviews the brief. '.repeat(34)+'There are 995 requests.';
  const base={scopeNow:()=>scope,financial:()=>false,decision:{sources:['confluence']},question:'Who reviews it?',
    lookup:async(_,args)=>({...args,title:'Reviews',content:'Morgan reviews the brief.'}),
    post:async()=>({data:{content:[{type:'text',text:JSON.stringify({answer,citations:[1],kind:'fact'})}]}})};
  const voice=await answerKnowledge({...base,spoken:true});
  assert.equal(voice.sourceMismatch,false);
  assert.equal(voice.text,[...answer].slice(0,850).join(''));
  const slack=await answerKnowledge(base);
  assert.equal(slack.text,answer);
  assert.equal(slack.sourceMismatch,true);
});

test('unrelated search results cannot force an unnecessary second answer to a spoken clarification',async()=>{
  const scope={revision:1,resources:['doc'],catalog:{doc:{type:'confluence',pageId:'2'}}};
  const run=async kind=>{
    let calls=0;
    const result=await answerKnowledge({spoken:true,scopeNow:()=>scope,financial:()=>false,
      decision:{sources:['confluence']},question:'Who signs off on this?',
      lookup:async(_,args)=>({...args,title:'Kickoff',source:'confluence',content:'Morgan prepares a deck.'}),
      post:async()=>{
        calls++;
        const value={answer:'Which deliverable do you mean?',citations:[],kind};
        return {data:{content:[{type:'text',text:JSON.stringify(value)}]}};
      }});
    assert.equal(calls,1);
    assert.deepEqual(result.sources,[]);
    return result.text;
  };
  assert.equal(await run('clarification'),'Which deliverable do you mean?');
  assert.doesNotMatch(await run('unavailable'),/Morgan/);
  await assert.rejects(run('fact'),/citation|source/);
});

test('provider timing counts audible progress separately from verified post-read speech',()=>{
  const {observeReply}=require('../../scripts/check-collaboration-provider');
  const report={answer_audio_bytes:0,references:0};
  const receive=observeReply(report,'Avery');
  const audio=level=>({type:'session.output_audio.delta',delta:Buffer.alloc(960,level).toString('base64')});
  const text=delta=>({type:'session.output_transcript.delta',delta});
  receive(audio(0),5);
  receive(text('Avery'),10);
  receive(audio(20),55);
  assert.equal(report.question_end_to_first_audio_ms,55);
  report.references=1;
  receive(audio(0),120);
  receive(audio(20),145);
  receive(text('The reviewer is Ave'),160);
  assert.equal(report.verified_spoken_answer,undefined);
  receive(text('ry.'),170);
  receive(audio(20),190);
  assert.equal(report.question_end_to_verified_reply_ms,170);
  assert.equal(report.verified_spoken_answer,true);
});

test('multiple provider ids for one utterance share the lookup, then new speech gets a fresh read',async()=>{
  const sent=[],answers=[];
  let begin,finish;
  const entered=new Promise(resolve=>{begin=resolve;});
  const wait=new Promise(resolve=>{finish=resolve;});
  const bridge=voiceLookup({bot:'same',available:()=>true,scopeNow:()=>({revision:'r'}),logger:{},
    store:{update:async()=>({changed:true})},send:event=>sent.push(event),
    answer:async({question})=>{answers.push(question);begin();await wait;return {text:'Verified.',sources:[]};}});
  const ask=(delta,start_ms)=>bridge.hear({type:'session.input_transcript.delta',delta,start_ms,end_ms:start_ms+500});
  const request=id=>bridge.delegate({delegation:{target:'client',id}});
  ask('Who reviews?',0);
  const first=request('one');
  await entered;
  const repeated=request('two');
  finish();
  await Promise.all([first,repeated]);
  await request('three');
  ask('How about tomorrow?',3000);
  await request('four');
  assert.deepEqual(answers,['Who reviews?','How about tomorrow?']);
  assert.deepEqual(sent.filter(e=>e.type==='session.commentary.append').map(e=>e.delegation_id),['two','four']);
});

test('the local provider check requires page identity and keeps the reviewer out of discovery',async()=>{
  const {pilot}=require('../../scripts/check-collaboration-provider');
  for(const site of [false,true]){
    const report={reads:0,searches:0};
    const {scopeNow,lookup}=pilot(site,report,'Taylor');
    await assert.rejects(lookup(scopeNow,{resource:'other',documentId:'record'}));
    let documentId='record';
    if(site){
      const hits=await lookup(scopeNow,{resource:'docs',search:'pilot'});
      assert.doesNotMatch(JSON.stringify(hits),/Taylor/);
      documentId=hits[0].documentId;
      await assert.rejects(lookup(scopeNow,{resource:'docs',documentId:'999'}));
    }
    const page=await lookup(scopeNow,{resource:'docs',documentId});
    assert.match(page.content,/Taylor/);
    assert.equal(report.searches>0,site);
    assert.equal(report.reads,1);
  }
});

test('independent spoken site searches overlap, preserve citation order and stay inside the grant',async()=>{
  const scope={revision:1,catalog:{docs:{type:'confluence',entireSite:true}},resources:['docs']};
  const reads=[],searches=[];
  let pending=0,peak=0;
  const reply=await answerKnowledge({spoken:true,scopeNow:()=>scope,financial:()=>false,question:'What do the records say?',
    lookup:async(_,args)=>{
      assert.equal(args.resource,'docs');
      if(args.search){
        searches.push(args.search);
        peak=Math.max(peak,++pending);
        await delay(args.search==='brief'?10:1);
        pending--;
        return [{documentId:'shared'},{documentId:args.search}];
      }
      reads.push(args.documentId);
      return {...args,title:'Document',content:'Read '+args.documentId+'.'};
    },
    post:async(_,body)=>{
      if(body.messages.length===1)return {data:{content:['brief','plan','plan','outside'].map((search,i)=>({
        id:'req'+i,type:'tool_use',name:'knowledge_search',input:{resource:i===3?'private':'docs',search}}))}};
      const records=body.messages.at(-1).content.map(r=>JSON.parse(r.content));
      assert.deepEqual(records[0].pages.map(p=>p.citation),[1,2]);
      assert.equal(records[1].pages[0].citation,3);
      assert.ok(records[3].unavailable);
      return {data:{content:[{type:'text',text:'{"answer":"Read plan.","citations":[3],"kind":"fact"}'}]}};
    }});
  assert.equal(reply.sources[0].documentId,'plan');
  assert.deepEqual(reads,['shared','brief','plan']);
  assert.equal(peak,2);
  assert.deepEqual(searches,['brief','plan']);
});

test('a direct attribution check uses participant evidence once, even after an unrelated document',async t=>{
  t.mock.timers.enable({apis:['setTimeout','Date'],now:10000});
  let decision;
  const sent=[],reads=[],checks=[];
  const live=voiceLookup({bot:'attribution',direct:true,available:()=>true,scopeNow:()=>({revision:'r'}),
    logger:{},store:{update:async()=>({changed:true})},appraisal:()=>decision,settleMs:30000,
    send:e=>sent.push(e),answer:async({question})=>{reads.push(question);return {text:'Prepare a deck.',sources:[]};},
    discussion:()=>'Participant: We need one more day.',
    recap:async(q,lines)=>{checks.push([q,lines]);return {text:'You said one more day.',sources:[]};}});
  t.after(live.cancel);
  const turn=async(delta,at,move,route,detail)=>{
    live.hear({type:'session.input_transcript.delta',delta,start_ms:at,end_ms:at+500});
    decision={move,route,detail,focus:'current'};
    live.classified(decision);
    t.mock.timers.tick(1);await new Promise(setImmediate);
  };
  await turn('What does the handbook say?',0,'work','knowledge','ordinary');
  live.delivered({delta:'Prepare a deck.'});
  await turn('Did I give you a date? What were my words?',4000,'recall','this_meeting','verify');
  await live.delegate({delegation:{id:'same',target:'client'}});
  await turn('Give me a second',8000,'pause','this_meeting','verify');
  t.mock.timers.tick(31000);await new Promise(setImmediate);
  assert.deepEqual(reads,['What does the handbook say?']);
  assert.deepEqual(checks,[['Did I give you a date? What were my words?','Participant: We need one more day.']]);
  assert.deepEqual(sent.filter(e=>e.type==='session.commentary.append').map(e=>e.content),
    ['Prepare a deck.','You said one more day.']);
});
test('a complete direct lookup starts on classification, and resumed speech prevents delivery',async()=>{
  for(const resume of [false,true]){
    let decision={route:'knowledge',move:'work',focus:'current',detail:'ordinary'};
    const sent=[];
    let calls=0;
    const live=voiceLookup({bot:'direct',direct:true,available:()=>true,scopeNow:()=>({revision:'r'}),
      logger:{},store:{update:async()=>({changed:true})},appraisal:()=>decision,settleMs:30000,
      send:e=>sent.push(e),answer:async()=>{
        calls++;
        if(resume)decision=null;
        return {text:'Read the brief.',sources:[]};
      }});
    live.hear({type:'session.input_transcript.delta',delta:'Who reviews?',start_ms:0,end_ms:500});
    live.classified(decision);
    await delay(20);
    live.cancel();
    assert.equal(calls,1);
    assert.equal(sent.filter(e=>e.type==='session.commentary.append').length,resume?0:1);
  }
});

test('complete direct briefs, history and grounded follow-ups start on appraisal and only slow reads need progress',async t=>{
  t.mock.timers.enable({apis:['setTimeout','Date'],now:10000});
  const tick=async ms=>{t.mock.timers.tick(ms);await new Promise(setImmediate);};
  let decision,finish,direct=true;
  const reads=[],spoken=[],links=[];
  const live=voiceLookup({bot:'direct',direct:()=>direct,available:()=>true,scopeNow:()=>({revision:'r'}),
    logger:{},store:{update:async()=>({changed:true})},appraisal:()=>decision,settleMs:30000,
    send:e=>{if(e.type==='session.commentary.append')spoken.push(e.content);},
    references:async sources=>links.push(sources),
    answer:async({route})=>{
      reads.push(route);
      await new Promise(resolve=>{finish=resolve;});
      return {text:'Verified.',sources:[{resource:'shared',documentId:'record'}]};
    }});
  t.after(live.cancel);
  let start=0;
  function ask(route,detail='ordinary'){
    decision={move:'work',focus:route==='followup'?'last':'current',route,detail};
    live.hear({type:'session.input_transcript.delta',delta:'Can you catch me up?',start_ms:start,end_ms:start+500});
    start+=4000;
    live.classified(decision);
  }
  ask('followup');await tick(1);
  ask('brief','unfinished');await tick(1);
  ask('history');direct=false;await tick(1);
  assert.deepEqual(reads,[]);
  direct=true;
  ask('brief','overview');await tick(1);
  assert.deepEqual(reads,['brief']);
  await tick(1700);finish();await tick(0);
  assert.deepEqual(spoken,['Verified.']);
  ask('followup','citation');await tick(1);
  assert.deepEqual(reads,['brief','followup']);
  await tick(2600);finish();await tick(0);
  assert.deepEqual(spoken,['Verified.','Let me check that for you.','Verified.']);
  ask('history');await tick(1);
  assert.deepEqual(reads,['brief','followup','history']);
  direct=false;
  await tick(2600);finish();await tick(0);
  assert.equal(spoken.length,3);
  assert.equal(links.length,2);
});

test('a roundup cites the sources briefly and passes the full authorized titles to chat',async()=>{
  const f=fixture();
  f.state.catalog.work.title='FY26 project 9912';
  f.state.catalog.wiki.title='Long technical title that should not be read aloud';
  const result=await answerKnowledge({...f.base,spoken:true,roundup:true,
    question:'Where did you see that?',decision:{route:'followup',detail:'citation'},
    history:[{roundup:true,sources:[['work','record'],['wiki','release.md']]}],
    lookup:async(...args)=>{
      const page=await f.base.lookup(...args);
      return {...page,title:f.state.catalog[page.resource].title};
    }});
  assert.equal(result.text,'I got that from Fleet and the client wiki.');
  assert.deepEqual(result.sources.map(s=>s.title),[f.state.catalog.work.title,f.state.catalog.wiki.title]);
  assert.equal(f.messages.length,0);
});

test('a question finishing after a provisional caption still gets one checked citation at the short floor',async t=>{
  const {createVoiceFloor}=require('../../src/surfaces/meeting/voice-floor');
  t.mock.timers.enable({apis:['setTimeout','Date'],now:10000});
  const tick=async ms=>{t.mock.timers.tick(ms);await new Promise(setImmediate);};
  for(const late of ['?',' new subject','revoke']){
    const calls=[],reads=[],spoken=[],links=[];
    let revision='scope',finish,at=0;
    const app=createMeetingAppraisal({acoustic:true,settleMs:65,available:()=>true,publish(){},
      onDecision:d=>bridge.classified(d),classify:async({turn})=>{
        calls.push(turn);
        return {event:'routine',issueIndex:-1,move:'work',initiative:false,focus:calls.length===1?'current':'last',
          route:calls.length===1?'brief':'followup',detail:['overview','unfinished','citation'][calls.length-1]};
      }});
    const bridge=voiceLookup({bot:'test',direct:true,available:()=>true,scopeNow:()=>({revision}),logger:{},
      appraisal:app.decision,store:{update:async()=>({changed:true})},references:async s=>links.push(s),
      send:e=>{if(e.type==='session.commentary.append')spoken.push(e.content);},
      answer:async({question,route})=>{
        reads.push(question);
        if(route==='followup')await new Promise(resolve=>{finish=resolve;});
        return {text:route,sources:[{resource:'work',documentId:'record'}],briefTurn:{client:'Oak'}};
      }});
    const floor=createVoiceFloor({current:()=>true,send(){},appraisal:app.decision,resume:app.resume,pause:app.pause});
    const audio=(ms,voiced=false)=>floor.input(Buffer.alloc(ms*48,voiced?4:0).toString('base64'));
    function hear(delta){
      const e={type:'session.input_transcript.delta',delta,start_ms:at,end_ms:at+=100};
      floor.hear(delta);app.hear(e);bridge.hear(e);
    }
    audio(80,true);hear('Catch me up on Oak');audio(1100);await tick(65);
    hear('.');hear(''); // Separate ASR tokens between classification and dispatch.
    await tick(1);
    at+=4000;
    audio(80,true);hear('What is the source?');audio(180);await tick(65);
    hear(' ');hear('for that update?');audio(640);
    assert.equal(floor.stats.turns,2);
    await tick(65);await tick(1);
    assert.deepEqual(reads,['Catch me up on Oak.','What is the source? for that update?']);
    if(late==='revoke')revision='changed';
    else hear(late);
    finish();await tick(100);
    assert.equal(calls.length,3); // One overview, two assessments of the follow-up.
    assert.deepEqual(spoken,late==='?'?['brief','followup']:['brief']);
    assert.equal(links.length,spoken.length);
    bridge.cancel();app.reset();
  }
});

test('a provider delegation after final silence still awaits the existing classifier',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const tick=async()=>{t.mock.timers.tick(65);await new Promise(setImmediate);};
  let calls=0,finish;
  const app=createMeetingAppraisal({acoustic:true,settleMs:65,available:()=>true,publish(){},
    classify:()=>{calls++;return new Promise(resolve=>{finish=resolve;});}});
  app.resume(true);app.hear({delta:'What is the source?',start_ms:10,end_ms:200});
  app.pause(false);await tick();
  app.pause(true);await tick();
  const decision=app.resolve();
  await tick();
  finish({event:'routine',issueIndex:-1,move:'work',focus:'last',initiative:false,route:'followup',detail:'citation'});
  assert.equal((await decision).detail,'citation');
  assert.equal(calls,1);
  app.reset();
});
