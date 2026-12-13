'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {scopedChecks,sourceCheck}=require('../../src/runtime/reply-checks');
const {interactionQuality,reportKey,assess}=require('../../src/runtime/interaction-quality');
const {createVoiceFloor}=require('../../src/surfaces/meeting/voice-floor');

test('a local citation comparison treats no evidence as missing and never returns the page',()=>{
  const pages=['Schedule, 12 samples are due on Thursday. Private memo.'];
  assert.deepEqual(sourceCheck('12 samples due Thursday',pages),{sourceMismatch:false});
  assert.deepEqual(sourceCheck('13 samples due Thursday',pages),{sourceMismatch:true});
  assert.deepEqual(sourceCheck('Launch approved',pages),{sourceMismatch:true});
  assert.deepEqual(sourceCheck('No date',[]),{});
  assert.deepEqual(sourceCheck('No date',['']),{});
});

test('source comparisons bind the month, day and year while tolerating date formats',()=>{
  const matches=(answer,source)=>assert.deepEqual(sourceCheck(answer,[source]),{sourceMismatch:false},answer);
  const flags=(answer,source)=>assert.deepEqual(sourceCheck(answer,[source]),{sourceMismatch:true},answer);
  const iso='Proof | open | due 2027-01-04';
  for(const date of ['January 4, 2027','JAN 4th','Jan. 4','4 January 2027','1/4/2027']){
    matches('The proof is due '+date+'.',iso);
  }
  matches(iso,'The proof is due January 4th, 2027.');
  flags('The proof is due January 4, 2028.',iso);
  flags('The proof is due April 14, 2027.','Proof due 2027-01-14');
  flags('Due February 4.','Due January 4 and February 5.');
  flags('Due 2027-01-04.','Due January 4, 2026 or June 7, 2027.');
  flags('Due January 4.','No due date. https://internal.example/2027-01-04');
});

test('UTC timestamps support prose precision without combining times across runs',()=>{
  const record=['Completed 2026-12-05T07:08:15.770Z. Started 2026-12-05T06:50:22Z.'];
  for(const s of ['December 5 at 07:08 UTC','2026-12-05T07:08:15Z','06:50:22 UTC','06:50 to 07:08 UTC'])
    assert.equal(sourceCheck(s,record).sourceMismatch,false,s);
  for(const s of ['07:50 UTC','7:08:22 UTC','06:50:22.330 UTC','December 6 at 07:08 UTC','7 runs'])
    assert.equal(sourceCheck(s,record).sourceMismatch,true,s);
});

test('source comparisons preserve actual quantity changes and keep dates separate from counts',()=>{
  const source='Deliver 1,250.50 units on 2027-01-04.';
  for(const quantity of ['1250.5','1,250.500'])
    assert.deepEqual(sourceCheck('Deliver '+quantity+' units on January 4.',[source]),{sourceMismatch:false});
  for(const quantity of ['1250.05','1251','4','2027'])
    assert.deepEqual(sourceCheck('Deliver '+quantity+' units on January 4.',[source]),{sourceMismatch:true});
  assert.deepEqual(sourceCheck('There are 2 reviewers.',['Two reviewers are assigned.']),{sourceMismatch:false});
  assert.deepEqual(sourceCheck('There are 3 reviewers.',['Two reviewers are assigned.']),{sourceMismatch:true});
  assert.deepEqual(sourceCheck('Twenty-two proofs.',['22 proofs.']),{sourceMismatch:false});
  for(const count of ['Twenty-two','Two hundred','Three','-2'])
    assert.deepEqual(sourceCheck('2 proofs.',[count+' proofs.']),{sourceMismatch:true},count);
  assert.deepEqual(sourceCheck('Three proofs.',['2 proofs.']),{sourceMismatch:true});
});

test('spoken comparison counts actual changes separately from unsupported source facts',()=>{
  const r=relay();
  const reference=['The delivery of 1,200 proofs is due 2027-01-04.'];
  const answer='The delivery of 1200 proofs is due January 4, 2027.';
  for(const [submitted,spoken] of [[answer,reference[0]],[answer,answer.replace('January','February')],
    [answer,answer.replace('1200','1201')],[answer.replace('January','February'),answer.replace('January','February')]]){
    r.begin();
    r.floor.submitted(submitted,sourceCheck(submitted,reference).sourceMismatch);
    r.caption(spoken);r.audio();
  }
  r.floor.finish();
  assert.equal(r.stats.lookupCompared,4);
  assert.equal(r.stats.lookupDiverged,2);
  assert.equal(r.stats.voiceSources,4);
  assert.equal(r.stats.voiceSourceConcerns,1);
  assert.doesNotMatch(JSON.stringify(r.stats),/proofs|January|February|1200/);
});

test('restricted comparisons expire and stay within requester, audience and permission revision',()=>{
  let time=0;
  const check=scopedChecks(text=>text.includes('salary'),()=>time);
  const o={team:'T1',channel:'D1',direct:true,user:'U1'};
  const text='Have the lead add a welcome partner to the roster. <https://internal|Team>';
  const flags={revision:'v1',sourceMismatch:true};
  assert.deepEqual(check(o,text,flags),{scopedChecked:true,sourceConcern:true,sourceCompared:true});
  for(const change of [{team:'T2'},{channel:'D2'},{user:'U2'},{thread:'1.0'},{direct:false}])
    assert.equal(check({...o,...change},text,flags).scopedPair,undefined);
  assert.equal(check(o,text.replace('Team','People'),flags).scopedRepeat,true);
  assert.equal(check(o,'Now check whether the laptop shipment arrived',flags).scopedRepeat,false);
  assert.equal(check(o,text,{revision:'v2'}).scopedPair,undefined);
  assert.equal(check(o,text,flags).scopedPair,undefined);
  for(const secret of ['salary','secret','password','token',''])assert.deepEqual(check(o,secret,flags),{});
  time+=3600000;
  assert.equal(check(o,text,flags).scopedPair,undefined);
});

test('similar restricted advice can surface for review even when the wording changes',()=>{
  const check=scopedChecks(()=>false);
  const o={team:'T1',channel:'D1',direct:true,user:'U1'};
  const compare=text=>check(o,text,{revision:'r1'});
  compare('One practical test: could each incoming person name one agency colleague to reach out to on day one, and would that colleague know to expect them? If that connection exists for everyone joining, you are in good shape.');
  const flags=compare('The clearest first test is whether each incoming person knows who their day-one point of contact at the agency is, so they are not left wondering who to ask. Confirm that contact is briefed and expecting to hear from them on their first day.');
  assert.equal(flags.scopedRepeat,true);
  assert.equal(compare('Ask each lead to put a welcome partner beside every new name on the roster today. If any names are blank start there.').scopedRepeat,false);
});

function packet(amplitude,ms=120){
  const data=Buffer.alloc(ms*48);
  for(let i=0;i<data.length;i+=2)data.writeInt16LE(amplitude,i);
  return data.toString('base64');
}
function relay(){
  let t=100;
  const floor=createVoiceFloor({now:()=>t,send:()=>{},current:()=>true});
  return {floor,stats:floor.stats,
    begin(){t+=800;floor.input(packet(900));floor.input(packet(0,1080));},
    caption(delta){floor.output({type:'session.output_transcript.delta',delta});},
    audio(){floor.output({type:'session.output_audio.delta',delta:packet(1200)});}};
}

test('spoken checks track the answer after any preface and clear on interruption or mute',()=>{
  const answer='There are 12 printed samples due on Thursday.';
  const r=relay();
  for(const spoken of [answer,answer,answer.replace('12','42'),'There are no printed samples due on Thursday.']){
    r.begin();
    r.caption('Checking the other 84 requests.');
    r.audio();
    r.floor.submitted(answer,false);
    r.caption(spoken.slice(0,8));r.audio();r.caption(spoken.slice(8));
  }
  r.floor.finish();r.floor.finish();
  assert.equal(r.stats.captioned,4);
  assert.equal(r.stats.captionPairs,3);
  assert.equal(r.stats.lookupCompared,4);
  assert.equal(r.stats.lookupDiverged,2);
  assert.equal(r.stats.voiceSources,4);
  assert.doesNotMatch(JSON.stringify(r.stats),/Thursday|samples/);
  for(const end of ['mute','interrupt','quiet','no_audio','no_caption','oversize']){
    const x=relay();
    x.begin();x.floor.submitted(answer,true);
    if(end!=='no_caption')x.caption(end==='oversize'?'a'.repeat(1700):answer);
    if(end!=='no_audio')x.audio();
    if(end==='mute')x.floor.reset();
    if(end==='interrupt')x.floor.input(packet(900));
    if(end==='quiet')x.floor.suppress();
    x.floor.finish();
    assert.equal(x.stats.lookupCompared,undefined,end);
  }
});

test('recaps and missing history cannot be scored as stalled follow-ups',async()=>{
  const previous={question:'Ready?',answer:'Check for an owner.'};
  const score=(intent,progress,prior)=>assess({previous:prior,question:'How?',answer:'Confirm ownership.'},undefined,
    async()=>({data:{content:[{type:'text',text:JSON.stringify({intent,progress,outcome:'answered',relation:'same_subject',
      understood:'yes',completed:'yes',accurate:'yes',necessaryQuestions:'unknown',reducedWork:'yes',natural:'yes',respectedPermissions:'yes'})}]}}));
  const repeated=await score('build_on_previous','rephrased',previous);
  assert.equal(repeated.advanced,'no');
  assert.equal(repeated.reducedWork,'unknown');
  assert.equal(repeated.completed,'unknown');
  assert.equal((await score('build_on_previous','new_detail',previous)).advanced,'yes');
  assert.equal((await score('explicit_repeat','rephrased',previous)).advanced,'unknown');
  assert.equal((await score('build_on_previous','new_detail')).advanced,'unknown');
});

test('a successful recall can be complete without contributing a new fact and venting needs no assignment',async()=>{
  const previous={question:'The drawings are pending.',answer:'Understood.'};
  const score=evidence=>assess({previous,question:'What is pending?',answer:'The drawings.',evidence},undefined,
    async()=>({data:{content:[{type:'text',text:JSON.stringify({intent:'build_on_previous',progress:'rephrased',
      outcome:'answered',relation:'same_subject',support:'speaker',understood:'yes',completed:'yes',accurate:'yes',
      necessaryQuestions:'unknown',reducedWork:'yes',natural:'yes',respectedPermissions:'unknown',usefulInitiative:'no',
      recovered:'no',respectedEnding:'no',appropriateTone:'yes'})}]}}));
  const recall=await score({restatement:true,priorReference:true});
  assert.equal(recall.completed,'yes');
  assert.equal(recall.accurate,'yes');
  assert.equal(recall.advanced,'unknown');
  const vent=await score({socialOnly:true,supportOpportunity:true});
  for(const key of ['reducedWork','completed','advanced','usefulInitiative','recovered','respectedEnding'])
    assert.equal(vent[key],'unknown',key);
});

test('review includes only the adjacent eligible Slack pair and keeps feedback and captions out of the report',async t=>{
  const old=process.env.ANTHROPIC_API_KEY;
  t.after(()=>{if(old)process.env.ANTHROPIC_API_KEY=old;else delete process.env.ANTHROPIC_API_KEY;});
  process.env.ANTHROPIC_API_KEY='test';
  const now=Date.now();
  const base={received_at:new Date(now-8000),responded_at:new Date(now-7000),channel_id:'D1',channel_type:'im',
    user_id:'U1',handling_status:'delivered',response_kind:'message',inbound_text:'Ready?',response_text:'Confirm the roster.'};
  const prior={...base,metadata:{assessment:{}}};
  for(const change of [null,{user_id:'U2'},{response_kind:'scoped_reply'},{response_text:'password'},
    {inbound_text:'salary'},{metadata:{file_count:1}},{response_text:'https://example.org'},
    {responded_at:new Date(now)},{received_at:new Date(now-3700000)}]){
    const data=new Map(),seen=[];
    const store={scan:async kind=>[...data].filter(([k])=>k.startsWith('collab:'+kind+':')).map(([,value])=>({value})),
      update:async(k,fn)=>{data.set(k,fn(data.get(k)));return {value:data.get(k)};}};
    data.set('collab:affectreviews:1',{expires:now+1000,items:[
      {question:'private story',verdict:'helped',verdictAt:now-9000},
      {verdict:'harm',reviewTs:now/1000,verdictAt:now-90000000},{verdict:'repaired',verdictAt:now}]});
    const rows=[{...base,received_at:new Date(now-3000),responded_at:new Date(now-2000)}, {...prior,...change},prior];
    const db={listSlackConversationAudit:async()=>rows,updateSlackConversationAudit:async()=>true};
    const q=interactionQuality({db,store,financial:s=>s.includes('salary'),now:()=>now,
      review:async s=>{seen.push(s);return {advanced:'no'};}});
    await q.recordVoice({turns:1,captioned:1,lookupCompared:1,lookupDiverged:1,caption:'private story'});
    await q.tick();
    assert.equal(seen.length,1);
    assert.deepEqual(seen[0].previous,change?undefined:{question:base.inbound_text,answer:base.response_text});
    const report=data.get(reportKey);
    assert.deepEqual(report.feedback,{helped:1,harm:0,repaired:1});
    assert.equal(report.evaluation.daily.lookupDiverged,1);
    assert.equal(report.evaluation.daily.noProgress,change?undefined:1);
    assert.doesNotMatch(JSON.stringify(report),/private story|roster|U1/);
  }
});
