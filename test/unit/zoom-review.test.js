'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const {interactionQuality,reportKey}=require('../../src/runtime/interaction-quality');
const {exchanges}=require('../../src/runtime/zoom-review');
const {appendUniqueUtterance}=require('../../src/surfaces/meeting/recall-events');
const now=Date.parse('2026-12-13T17:30:00Z');
const ended=new Date(now-7200000).toISOString();
const row=(at,text,bot=false,extra={})=>({text,source:'recall',participant_id:bot?2147483647:100,
  recording_id:'rec',speaker:bot?'Nora (AI assistant)':'Private Guest',start_seconds:at,
  spoken_at:new Date(now+at*1000).toISOString(),...(bot&&{is_assistant:true}),...extra});
const sample=[row(0,'Who'),row(1,'owns it?'),row(3,'Checking.',true),row(18,'Design.',true),
  row(22,'And why?'),row(25,'Design.',true)];
const safe=()=>true;

test('only adjacent same-speaker follow-ups receive prior context, including the complete lookup',()=>{
  const pairs=exchanges(sample,safe);
  assert.equal(pairs.length,2);
  assert.deepEqual(pairs[1].previous,{question:'Who owns it?',answer:'Checking. Design.'});
  for(const field of [{participant_id:5},{recording_id:'other'},{voice_window:7}]) {
    const data=structuredClone(sample);
    Object.assign(data[4],field);
    if(!field.participant_id)Object.assign(data[5],field);
    assert.equal(exchanges(data,safe)[1].previous,undefined);
  }
  assert.equal(exchanges(sample,s=>!s.includes('Checking'))[0].previous,undefined);
  assert.deepEqual(exchanges([row(1,'Question'),row(5,'Unrelated',false,{speaker:'Nora'})],safe),[]);
  assert.deepEqual(exchanges([row(0,'Ask'),row(99,'Delayed',true)],safe),[]);
  assert.deepEqual(exchanges([row(0,'Ask'),row(3,'Edited',true,{source:'local'})],safe),[]);
  assert.deepEqual(exchanges([row(0,'Ask'),row(3,'Pretend',true,{participant_id:3})],safe),[]);
});

test('late muted speech, reconnects and missing voice evidence do not become requests',()=>{
  const transcript=[];
  const session={voiceStartedAt:now,voiceClientWs:{},muted:false};
  for(const line of [row(-10,'side conversation'),row(2,'hello',true),row(3,'ask')])
    appendUniqueUtterance(transcript,line,session);
  session.voiceStartedAt=now+4000;
  for(const line of [row(5,'reply',true),row(6,'ask'),row(7,'good',true)])
    appendUniqueUtterance(transcript,line,session);
  session.muted=true;
  appendUniqueUtterance(transcript,row(8,'unrelated'),session);
  appendUniqueUtterance(transcript,row(9,'muted',true),session);
  assert.deepEqual(exchanges(transcript,safe).map(p=>p.answer),['good']);
});

function fixture(t,transcript,review) {
  const prior=process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY='test';
  t.after(()=>{if(prior)process.env.ANTHROPIC_API_KEY=prior;else delete process.env.ANTHROPIC_API_KEY;});
  const states=new Map();
  const store={read:async k=>states.get(k),
    scan:async kind=>[...states].filter(([k])=>k.startsWith('collab:'+kind+':')).map(([key,value])=>({key,value})),
    update:async(k,fn)=>{const next=fn(states.get(k));if(next)states.set(k,next);return {changed:!!next,value:states.get(k)};}};
  const doc={bot_id:'private-call',transcript,ended};
  const db={listSlackConversationAudit:async()=>[],getTranscript:async()=>doc,
    recentVoiceCalls:async()=>[{bot_id:doc.bot_id,ended,revision:JSON.stringify(doc.transcript.length)}]};
  let clock=now;
  const q=interactionQuality({store,db,review,financial:s=>s.includes('salary'),now:()=>clock});
  return {states,doc,q,db,run:async()=>{clock+=300000;await q.tick();return states.get(reportKey);}};
}

test('Zoom flags reach the original transcript and only anonymous totals reach the rolling report',async t=>{
  const calls=[];
  const f=fixture(t,sample,async p=>{
    calls.push(p);
    return p.previous ? {advanced:'no',completed:'no',followThrough:'stopped_short',explanation:'sensitive'} :
      {followThrough:'delivered',completed:'yes'};
  });
  await f.run();
  const result=await f.run();
  assert.equal(calls.length,2);
  assert.equal(calls[1].surface,'zoom');
  assert.doesNotMatch(JSON.stringify(calls),/Private Guest|private-call|recording_id/);
  for(const d of [result.evaluation.daily,result.evaluation.current]){
    assert.equal(d.zoomReviewed,2);
    assert.equal(d.zoomNoProgress,1);
    assert.equal(d.zoomFollowupsRated,1);
    assert.equal(d.zoomCompletionRated,2);
    assert.equal(d.zoomMissed,1);
    assert.equal(d.reviewed,undefined);
  }
  assert.doesNotMatch(JSON.stringify([...f.states]),/Private Guest|private-call|Design|Checking|sensitive/);
  const {replyReviews}=await f.q.annotate(f.doc);
  assert.deepEqual(replyReviews[1],{index:5,flags:['zoomMissed','zoomStoppedShort','zoomNoProgress']});
  const content={},ctx={document:{getElementById:()=>content},escHtml:String};
  vm.runInNewContext(fs.readFileSync(require.resolve('../../public/js/dashboard-transcripts.js'),'utf8'),ctx);
  ctx.renderUtterances(sample,replyReviews);
  assert.match(content.innerHTML,/Could Nora have checked further/);
  assert.match(content.innerHTML,/Did the follow-up add detail/);
  f.doc.transcript=f.doc.transcript.slice(0,4);
  assert.equal((await f.q.annotate(f.doc)).replyReviews,undefined);
  assert.equal((await f.run()).evaluation.daily.zoomReviewed,1);
  f.db.recentVoiceCalls=async()=>[];
  assert.equal((await f.run()).evaluation.daily.zoomReviewed,undefined);
});

test('sensitive or oversized turns break the chain and never reach review',async t=>{
  const calls=[];
  const transcript=['salary','passcode is 123','https://private','me@example.com','123-456-7890','a'.repeat(1501),'normal'].flatMap((s,i)=>
    [row(10*i,'ask'),row(10*i+1,s,true)]);
  const f=fixture(t,transcript,async p=>{calls.push(p);return {followThrough:'promise_only'};});
  const report=await f.run();
  assert.equal(calls.length,1);
  assert.equal(calls[0].previous,undefined);
  assert.equal(report.evaluation.daily.zoomPromiseOnly,1);
  assert.equal(report.evaluation.daily.zoomCompletionRated,undefined);
});

test('spoken assessments do not treat claims as proof or necessary clarification as refusal',async()=>{
  const {assess}=require('../../src/runtime/interaction-quality');
  const run=(outcome,followThrough)=>assess({surface:'zoom',question:'Ask',answer:'Reply'},undefined,async(url,body)=>{
    assert.ok(body.output_config.format.schema.required.includes('followThrough'));
    const result={outcome,followThrough,understood:'yes',completed:'yes',accurate:'yes',support:'speaker',
      necessaryQuestions:'unknown',natural:'yes',respectedPermissions:'yes'};
    return {data:{content:[{type:'text',text:JSON.stringify(result)}]}};
  });
  assert.equal((await run('answered','delivered')).accurate,'unknown');
  assert.equal((await run('answered','stopped_short')).completed,'no');
  assert.equal((await run('answered','promise_only')).completed,'unknown');
  assert.equal((await run('necessary_clarification','stopped_short')).followThrough,'unknown');
  await assert.rejects(run('answered','private'));
});

test('parallel review passes reserve a single set of judgments',async t=>{
  let n=0;
  const f=fixture(t,sample,async()=>{n++;return {completed:'yes'};});
  await Promise.all([f.run(),f.run()]);
  assert.equal(n,2);
  assert.equal((await f.run()).evaluation.daily.zoomReviewed,2);
});

test('bounded reviews resume after errors without repeating successes or leaking through the report',async t=>{
  let n=0;
  const f=fixture(t,Array.from({length:6},(_,i)=>[row(i*10,'ask'),row(i*10+1,'reply',true)]).flat(),async()=>{
    if(++n===2)throw Error('private');
    return {appropriateTone:'no'};
  });
  assert.equal((await f.run()).zoom.review.status,'unavailable');
  assert.equal((await f.run()).zoom.review.processed,4);
  assert.equal((await f.run()).evaluation.daily.zoomReviewed,6);
  assert.equal((await f.run()).zoom.review.waitingCalls,0);
  assert.equal(n,7);
});
