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

test('earlier spoken context follows a contiguous speaker and stops on a handoff',()=>{
  const pairs=exchanges([...sample,row(32,'What about tomorrow?'),row(35,'Yes',true),
    row(40,'How about Friday?',false,{participant_id:101}),row(44,'No',true)],safe);
  assert.equal(pairs[2].earlier[0].question,'Who owns it?');
  assert.equal(pairs[3].earlier,undefined);
  assert.equal(pairs[3].previous,undefined);
});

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

test('missing short replies are appended once, reviewed and displayed in spoken order without changing edit indices',async t=>{
  const {finishPlayback,mergeAuthoritativeRecallTranscript,recallDownloadToUtterances}=require('../../src/surfaces/meeting/recall-events');
  const ask=(at,text)=>row(at,text,false,{voice_window:now});
  const spoken=(at,text)=>row(at,text,true,{source:'voice_playback',source_id:'voice_playback:'+at,
    end_seconds:at+0.5,voice_window:now,timestamp:new Date(now+at*1000).toISOString()});
  const transcript=[ask(1,'What is two plus five?'),ask(6,'Double that?'),ask(11,'Again?'),
    row(13.9,'14',true,{voice_window:now})];
  const rows=[spoken(3,'Seven.'),spoken(9,'Fourteen.'),spoken(13,'Fourteen.')];
  const session={transcript,flushPlaybackCaptions(){this.playbackCaptions=rows;}};
  finishPlayback(session);
  finishPlayback(session);
  assert.equal(transcript.length,6);
  const pairs=exchanges(transcript,safe);
  assert.deepEqual(pairs.map(p=>[p.index,p.answer]),[[4,'Seven.'],[5,'Fourteen.'],[3,'14']]);
  assert.equal(pairs[1].previous.answer,'Seven.');
  for(const edit of [{voice_window:null},{source_id:'local'},{participant_id:1},{is_assistant:false},{recording_id:''},{end_seconds:null}])
    assert.deepEqual(exchanges([transcript[0],{...rows[0],...edit}],safe),[]);
  const f=fixture(t,transcript,async()=>({completed:'yes'}));
  await f.run();
  const view=await f.q.annotate(f.doc);
  assert.deepEqual(view.spokenOrder,[0,4,1,5,2,3]);
  const content={},ctx={document:{getElementById:()=>content},escHtml:String};
  vm.runInNewContext(fs.readFileSync(require.resolve('../../public/js/dashboard-transcripts.js'),'utf8'),ctx);
  ctx.renderUtterances(transcript,view.replyReviews,view.spokenOrder);
  assert.ok(content.innerHTML.indexOf('id="utt-4"')<content.innerHTML.indexOf('id="utt-1"'));
  const downloaded=recallDownloadToUtterances([{participant:{id:2147483647},words:[
    {text:'14',start_timestamp:{relative:8.9},end_timestamp:{relative:9.8}}]}],{recordingId:'rec',startedAt:now});
  const merged=mergeAuthoritativeRecallTranscript(downloaded,rows.slice(0,2));
  assert.deepEqual(merged.map(r=>r.text),['Seven.','14']);
  const other=mergeAuthoritativeRecallTranscript(downloaded,[{...rows[1],recording_id:'next'}]);
  assert.equal(other.length,2);
});

test('outbound audio lag cannot duplicate a short answer or erase the next turn',()=>{
  const {finishPlayback}=require('../../src/surfaces/meeting/recall-events');
  for(const intervening of [false,true]){
    const spoken=row(32.8,'Seven.',true,{source:'voice_playback',source_id:'voice_playback:1',voice_window:now,end_seconds:33.5});
    const transcript=[row(34.2,'7',true,{voice_window:now})];
    if(intervening)transcript.unshift(row(33.6,'Again?'));
    finishPlayback({transcript,playbackCaptions:[spoken]});
    assert.equal(transcript.includes(spoken),intervening);
  }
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

test('only measured gaps reach the transcript and anonymous timing counts',async t=>{
  const transcript=[row(0,'First',false,{end_seconds:1}),row(4.25,'Answer',true),
    row(6,'Next'),row(7,'Answer',true)];
  const f=fixture(t,transcript,async()=>({completed:'yes'}));
  const d=(await f.run()).evaluation.daily;
  assert.equal(d.zoomTimed,1);
  assert.equal(d.zoomLongGap,1);
  const {replyReviews}=await f.q.annotate(f.doc);
  assert.equal(replyReviews[0].gapMs,3250);
  assert.equal(replyReviews[1].gapMs,undefined);
  assert.doesNotMatch(JSON.stringify([...f.states]),/First|Next|Private Guest/);
});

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

test('all final event delivery orders keep the spoken context and the original answer index',()=>{
  function* orders(rows) {
    if (!rows.length) yield [];
    for (const row of rows) for (const rest of orders(rows.filter(r=>r!==row))) yield [row,...rest];
  }
  for(const rows of orders(sample)){
    const pairs=exchanges(rows,safe);
    assert.deepEqual(pairs.map(p=>[p.question,p.answer,p.index]),[
      ['Who owns it?','Checking. Design.',rows.indexOf(sample[2])],
      ['And why?','Design.',rows.indexOf(sample[5])]
    ]);
    assert.deepEqual(pairs[1].previous,{question:'Who owns it?',answer:'Checking. Design.'});
  }
  const removed=row(8,'filtered',false,{voice_window:null});
  assert.deepEqual(exchanges([row(0,'ask'),row(9,'answer',true),removed],safe),[]);
});

test('interrupted fragments are not scored as complete answers or carried into the next turn',()=>{
  const rows=[row(1,'first'),row(2,'partial',true,{end_seconds:5}),row(4,'instead'),row(6,'second',true)];
  const pairs=exchanges(rows,safe);
  assert.deepEqual(pairs.map(p=>[p.question,p.answer,p.previous]),[['instead','second',undefined]]);
});

test('Recall bot metadata and reserved ids take precedence over display names',()=>{
  const {parseRecallTranscriptEvent}=require('../../src/surfaces/meeting/recall-events');
  const {discussionLine}=require('../../src/surfaces/meeting/live-discussion');
  const line=(id,is_bot)=>parseRecallTranscriptEvent({event:'transcript.data',data:{
    recording:{id:'rec'},data:{participant:{id,name:'Nora',is_bot},
      words:[{text:'question',start_timestamp:{relative:1},end_timestamp:{relative:2.1}}]}}}).utterance;
  const bot=line(44,true), human=line(55,false);
  const context=r=>discussionLine(r,{recording:'rec',since:0},()=>false);
  assert.deepEqual(exchanges([bot,row(3,'reply',true)],safe),[]);
  assert.equal(context({...bot,speaker:'Scribe'}),'');
  assert.match(context(human),/question/);
  assert.equal(context({...human,participant_id:'2147483647',speaker:'Agent'}),'');
  assert.equal(human.end_seconds,2.1);
});

test('a delayed final wholly inside the last voice session survives mute or reconnect',()=>{
  const {closeVoiceWindow}=require('../../src/surfaces/meeting/recall-events');
  const session={voiceStartedAt:now,voiceClientWs:{},muted:false}, transcript=[];
  appendUniqueUtterance(transcript,row(1,'ask'),session);
  closeVoiceWindow(session,now+4000);
  session.muted=true;
  appendUniqueUtterance(transcript,row(2,'reply',true,{end_seconds:3}),session);
  appendUniqueUtterance(transcript,row(3,'cut off',true,{end_seconds:5}),session);
  session.muted=false;
  session.voiceStartedAt=now+7000;
  appendUniqueUtterance(transcript,row(6,'muted'),session);
  appendUniqueUtterance(transcript,row(8,'hello',true),session);
  assert.deepEqual(transcript.map(r=>r.voice_window),[now,now,null,null,now+7000]);
  assert.deepEqual(exchanges(transcript,safe).map(p=>p.answer),['reply']);
});

test('review and learning use the same spoken follow-up after a late delivery and invalidate edits',async t=>{
  const transcript=[sample[4],sample[5],sample[1],sample[3],sample[2],sample[0]];
  const f=fixture(t,transcript,async p=>p.previous ? {advanced:'no'} : {completed:'yes'});
  await f.run();
  const examples=await f.q.examples(now);
  assert.equal(examples.length,1);
  assert.equal(examples[0].question,'And why?');
  assert.deepEqual(examples[0].previous,{question:'Who owns it?',answer:'Checking. Design.'});
  assert.deepEqual((await f.q.annotate(f.doc)).replyReviews[1],{index:1,flags:['zoomNoProgress']});
  f.doc.transcript[1]={...sample[5],text:'edited'};
  assert.deepEqual(await f.q.examples(now),[]);
});

test('authoritative recovery keeps verified voice windows and never guesses them for missing lines',()=>{
  const {mergeAuthoritativeRecallTranscript}=require('../../src/surfaces/meeting/recall-events');
  const live=[row(1,'question'),row(2,'reply',true),row(3,'muted'),row(4,'mute',true)].map((r,i)=>
    ({...r,source_id:'recall:'+i,voice_window:i<2?now:null}));
  const all=live.concat([row(5,'gap'),row(6,'new',true)]).map((r,i)=>({
    source:'recall',source_id:'recall:'+i,text:r.text,timestamp:r.spoken_at,speaker:r.speaker,
    ...(r.is_assistant&&{is_assistant:true,participant_id:r.participant_id})}));
  const recovered=mergeAuthoritativeRecallTranscript(all,live);
  assert.deepEqual(exchanges(recovered,safe).map(p=>p.answer),['reply']);
  assert.equal(recovered[2].voice_window,null);
  assert.equal(recovered[4].voice_window,undefined);
});

test('overlapping segments from one person stay together but simultaneous requests are ambiguous',()=>{
  const first=row(1,'Who',false,{end_seconds:2});
  const last=row(1.98,'owns it?');
  const answer=row(3,'Design.',true);
  assert.equal(exchanges([first,last,answer],safe)[0].question,'Who owns it?');
  assert.deepEqual(exchanges([first,{...last,participant_id:2},answer],safe),[]);
  assert.deepEqual(exchanges([row(1,'One'),row(1,'Two',false,{participant_id:2}),answer],safe),[]);
  assert.deepEqual(exchanges([row(3,'Ask'),answer],safe),[]);
});

test('mute ends voice eligibility immediately even when the socket closes later',t=>{
  const {recallAdapter}=require('../../src/integrations/collaboration-recall');
  const {closeVoiceWindow}=require('../../src/surfaces/meeting/recall-events');
  const transcript=[],session={voiceStartedAt:now,muted:false,voiceClientWs:{readyState:1,send(){},close(){}}};
  t.mock.method(Date,'now',()=>now+4000);
  recallAdapter({sessions:()=>({bot:session})}).onMute('bot',true);
  closeVoiceWindow(session,now+4900);
  for(const line of [row(3,'late',true,{end_seconds:3.8}),row(4.3,'muted',false,{end_seconds:4.5})])
    appendUniqueUtterance(transcript,line,session);
  assert.deepEqual(transcript.map(r=>r.voice_window),[now,null]);
  assert.equal(session.previousVoiceWindow.end,now+4000);
});

test('a long overlapping speaker prevents scoring across multiple intervening turns',()=>{
  const rows=[row(0,'A',false,{end_seconds:12}),row(1,'B',false,{participant_id:2,end_seconds:2}),
    row(3,'C',false,{participant_id:3,end_seconds:4}),row(5,'ambiguous',true,{end_seconds:6}),
    row(13,'clear',false,{participant_id:3}),row(15,'reply',true)];
  assert.deepEqual(exchanges(rows,safe).map(p=>[p.question,p.answer,p.previous]),[['clear','reply',undefined]]);
});
