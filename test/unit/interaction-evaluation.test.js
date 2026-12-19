'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const {interactionQuality,reportKey} = require('../../src/runtime/interaction-quality');
const {evaluate,historyKey} = require('../../src/runtime/interaction-evaluation');
const {createVoiceFloor} = require('../../src/surfaces/meeting/voice-floor');
const {voiceLookup} = require('../../src/surfaces/meeting/live-lookup');
const hour=3600000, now=Date.parse('2026-12-12T15:15:00Z'), received=now-2*hour;
const turn = (ms, fields={})=>({received_at:new Date(received),responded_at:new Date(received+ms),
  channel_id:'D1',user_id:'U1',inbound_ts:'1.1',handling_status:'delivered',response_kind:'message',...fields});
function memory() {
  const state=new Map();
  return {read:async key=>state.get(key),
    scan:async kind=>[...state].filter(([k])=>k.startsWith('collab:'+kind+':')).map(([,value])=>({value})),
    update:async(key,fn)=>{
      const next=fn(state.get(key));
      if (next) state.set(key,next);
      return {changed:!!next,value:state.get(key)};
    }};
}

test('explicit QA joins stay out of staff reviews, learning and call counters',async()=>{
  const store=memory(),seen=[];
  const db={listSlackConversationAudit:async()=>[],recentVoiceCalls:async(at,excluded)=>{seen.push(excluded);return [];}};
  const quality=interactionQuality({store,db,now:()=>now,financial:()=>false});
  await quality.markTest('test-call');
  for(const bot of ['test-call','normal']){
    await quality.recordVoice({turns:3},bot);
    await store.update('collab:lookup:'+bot,()=>({bot,status:'submitted',at:received,expires:now+hour}));
  }
  await quality.tick();
  await quality.examples(now);
  assert.deepEqual(seen,[['test-call'],['test-call']]);
  const summary=await store.read(reportKey);
  assert.equal(summary.zoom.turns,3);
  assert.equal(summary.zoom.lookups,1);
  assert.deepEqual(summary.zoom.tests,{calls:1,sessions:1,lookups:1,unclassified:0});
  assert.doesNotMatch(JSON.stringify(summary),/test-call/);
});
test('Slack receipts must match timestamp and Nora identity without edits, files or neighboring messages',async t=>{
  const {readReceipt}=require('../../src/surfaces/slack/web-api');
  const row={channel_id:'D',thread_ts:'1.1',response_slack_timestamps:['2.2']};
  const own={user:'bot',ts:'2.2',text:'Review me'};
  let message=own;
  t.mock.method(require('axios'),'get',async(url,{params})=>{
    assert.equal(params.oldest,'2.2');assert.equal(params.latest,'2.2');
    return {data:{ok:true,messages:[url.endsWith('replies')?message:{...own,ts:'3.3'}]}};
  });
  assert.equal(await readReceipt(row,'bot'),own.text);
  for(const change of [{user:'other'},{ts:'3.3'},{edited:{}},{files:[{}]}]){
    message={...own,...change};assert.equal(await readReceipt(row,'bot'),undefined);
  }
});
test('private and PM reviews read a verified receipt once and persist grades alone',async t=>{
  const old=process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY='unit';
  t.after(()=>old===undefined?delete process.env.ANTHROPIC_API_KEY:process.env.ANTHROPIC_API_KEY=old);
  const store=memory(),saved=[],asked=[];
  const rows=['scoped_reply','pm_reply','pm_reply','meeting_status'].map((response_kind,i)=>
    turn(100,{interaction_id:i,inbound_text:'How is it going?',response_kind,response_slack_timestamps:[String(i)]}));
  const db={listSlackConversationAudit:async()=>rows,updateSlackConversationAudit:async(id,patch)=>saved.push(patch)};
  const quality=interactionQuality({store,db,now:()=>now,financial:s=>s.includes('budget'),
    readReceipt:async row=>row.interaction_id===2?'budget':'Still in review. <https://example.test/?s=private|source>',
    review:async sample=>{asked.push(sample.answer);return {completed:'yes'};}});
  await quality.tick();
  assert.deepEqual(asked,['Still in review. [link]','Still in review. [link]']);
  assert.equal((await store.read(reportKey)).slack.counts.receiptReviews,2);
  assert.doesNotMatch(JSON.stringify([saved,rows,await store.read(reportKey)]),/Still in|budget|example.test/);
});
test('the Zoom quality report carries only bounded counters and never retains screen or voice evidence',async()=>{
  const store=memory(),voice=[{at:received,turns:4,ordinaryFast:2,ordinaryTurns:3,invitedTurns:2,missedInvites:1,
    visualRated:2,visualMismatch:1,screenCues:4,screenRequests:1,screenConflicts:1,screenExpired:0,
    view:'sensitive evidence',reply:'sensitive evidence',untrusted:100}];
  const result=await evaluate(store,[],[],[],voice,now);
  assert.equal(result.daily.visualMismatch,1);
  assert.equal(result.daily.screenConflicts,1);
  assert.equal(result.current.ordinaryFast,2);
  assert.equal(result.current.missedInvites,1);
  assert.doesNotMatch(JSON.stringify([result,await store.read(historyKey)]),/untrusted|sensitive evidence/);
});
test('onboarding latency counts only confirmed, timed guide replies',async()=>{
  const guide={response_kind:'scoped_reply',metadata:{quality:{guideReply:true}}};
  const result=await evaluate(memory(),[turn(1500,guide),turn(90),turn(100, {...guide,handling_status:'unconfirmed'}),
    turn(1,{...guide,responded_at:null})],[],[],[],now);
  assert.equal(result.daily.guideTimed,1);
  assert.equal(result.daily.guideMs,1500);
});

test('review can find a lost subject and an embellishment before the last exchange without storing text',async t=>{
  const old=process.env.ANTHROPIC_API_KEY;
  t.after(()=>{if(old)process.env.ANTHROPIC_API_KEY=old;else delete process.env.ANTHROPIC_API_KEY;});
  process.env.ANTHROPIC_API_KEY='test';
  const store=memory(),seen=[];
  const rows=['How do you feel about it?','We are excited.','We announced an exhibit.'].map((text,i)=>turn(20,{
    received_at:new Date(received-i*1000),responded_at:new Date(received-i*1000+20),interaction_id:i,channel_type:'im',
    inbound_text:text,response_text:'Thanks',metadata:i?{assessment:{}}:{quality:{socialOnly:true}}}));
  const db={listSlackConversationAudit:async()=>rows,updateSlackConversationAudit:async()=>true};
  await interactionQuality({db,store,financial:()=>false,now:()=>now,review:async sample=>{
    seen.push(sample);
    return {continuity:'no',warmth:'yes',groundedReaction:'no'};
  }}).tick();
  assert.equal(seen[0].earlier[0].question,rows[2].inbound_text);
  const report=await store.read(reportKey);
  assert.equal(report.slack.reviews.groundedReaction.no,1);
  assert.equal(report.slack.reviews.continuity.no,1);
  assert.ok(!JSON.stringify(report).includes(rows[2].inbound_text));
});

test('busy review drains oldest eligible requests behind corrections with a hard cap, no duplication or spam',async t=>{
  const old=process.env.ANTHROPIC_API_KEY;
  t.after(()=>{if(old)process.env.ANTHROPIC_API_KEY=old;else delete process.env.ANTHROPIC_API_KEY;});
  process.env.ANTHROPIC_API_KEY='test';
  const store=memory(), calls=[];
  const rows=Array.from({length:23},(_,i)=>turn(220,{interaction_id:i,inbound_text:'question '+i,
    response_text:'response',metadata:{quality:{correction:i===3}}}));
  rows.unshift({...rows[0],inbound_text:'secret file',metadata:{file_count:1}});
  const db={listSlackConversationAudit:async()=>rows,updateSlackConversationAudit:async id=>{calls.push(id);return true;}};
  const q=interactionQuality({db,store,financial:()=>false,now:()=>now,review:async()=>({completed:'unknown'})});
  for (let i=0;i<8;i++) {
    await q.tick();
    assert.deepEqual((await store.read(reportKey)).reviewQueue,{processed:i===7?2:3,waiting:Math.max(0,23-3*(i+1))});
  }
  assert.deepEqual(calls.slice(0,3),[3,22,21]);
  assert.equal(new Set(calls).size,23);
  await q.tick();
  assert.equal(calls.length,23);
});

test('cancellation and upstream failure stop the batch and keep remaining rows eligible',async t=>{
  const old=process.env.ANTHROPIC_API_KEY;
  t.after(()=>{if(old)process.env.ANTHROPIC_API_KEY=old;else delete process.env.ANTHROPIC_API_KEY;});
  process.env.ANTHROPIC_API_KEY='test';
  for(const mode of ['cancel','error']){
    const store=memory(),c=new AbortController();
    const db={listSlackConversationAudit:async()=>Array.from({length:8},()=>turn(220,{inbound_text:'ask',response_text:'response'})),
      updateSlackConversationAudit:assert.fail};
    let calls=0;
    await interactionQuality({db,store,financial:()=>false,now:()=>now,review:async()=>{
      calls++;
      if(mode==='error')throw Error('provider');
      c.abort();return {};
    }}).tick({signal:c.signal});
    assert.deepEqual((await store.read(reportKey)).reviewQueue,{processed:0,waiting:8});
    assert.equal(calls,1);
  }
});

test('reviewer cannot infer successful completion from social turns, unseen context, or a switched topic',async()=>{
  const {assess}=require('../../src/runtime/interaction-quality');
  async function review(fields,evidence={}) {
    const base={understood:'yes',completed:'yes',accurate:'yes',necessaryQuestions:'yes',natural:'yes',respectedPermissions:'yes',
      outcome:'answered',support:'speaker',relation:'same_subject'};
    return assess({question:'Test question',answer:'Response',evidence},undefined,async()=>({data:{
      content:[{type:'text',text:JSON.stringify({...base,...fields})}]}}));
  }
  for (const [fields,evidence] of [[{outcome:'necessary_clarification'}],[{outcome:'pending'}],
    [{outcome:'social'}],[{relation:'unseen_context'}],[{completed:'no'},{priorReference:true}],
    [{outcome:'missed'},{socialOnly:true}]]) {
    const ratings=await review(fields,evidence);
    assert.equal(ratings.completed,'unknown');
    assert.equal(ratings.accurate,'unknown');
  }
  for(const relation of ['different_subject','ignored_answer']){
    for(const outcome of ['pending','necessary_clarification','missing_context']){
      const unclear=await review({relation,outcome,reducedWork:'yes'});
      assert.equal(unclear.completed,'unknown');
      assert.equal(unclear.reducedWork,'unknown');
    }
    const result=await review({relation,reducedWork:'yes'});
    assert.equal(result.reducedWork,'unknown');
    assert.equal(result.completed,'no');
    assert.equal(result.understood,'no');
    assert.equal(result.accurate,'unknown');
  }
  assert.equal((await review({support:'unverified'})).accurate,'unknown');
  assert.equal((await review({support:'unverified'},{verifiedTasks:1})).accurate,'yes');
  assert.equal((await review({})).respectedPermissions,'unknown');
});

test('Slack timing uses precise dates, separates deferred work by requester and follows verified delivery',async()=>{
  const origin={kind:'slack',requester:'U1',channel:'D1',request_ts:'1.1'};
  const job={origin,created_at:received,status:'done',delivery:{state:'delivered',at:received+9999},
    connection_id:'native-nora-brief',label:'meeting prep'};
  const rows=[turn(1999),turn(2999,{user_id:'U2'}),turn(3000,{channel_id:'D2'}),
    turn(1000,{inbound_ts:'2.2',response_kind:'scoped_reply'}),turn(1,{response_kind:'meeting_status'}),
    turn(2,{response_kind:'reaction'}),turn(50,{handling_status:'intentionally_skipped'}),
    turn(-2,{responded_at:null,inbound_ts:'3.3'}),turn(3,{handling_status:'unconfirmed'})];
  const {daily:d}=await evaluate(memory(),rows,[job],[],[],now);
  assert.deepEqual(d,{replies:5,scopedReplies:1,acks:1,fastAcks:1,preps:1,fastPreps:1,timed:3,fast:2,deliveryIssues:1});
  for (const change of [{status:'failed'},{delivery:{state:'unconfirmed',at:received+22}}]) {
    const {daily}=await evaluate(memory(),[turn(2000)],[{...job,...change}],[],[],now);
    assert.deepEqual(daily,{replies:1,acks:1});
  }
  const {daily}=await evaluate(memory(),[turn(2000)],[{...job,delivery:{state:'delivered',at:received+10000}}],[],[],now);
  assert.deepEqual(daily,{replies:1,acks:1,preps:1});
});

test('one receipt for different requests warrants investigation, multi-part replies and another channel do not',async()=>{
  const fields={response_slack_timestamps:['1.2','1.3']};
  const rows=[turn(1,fields),turn(2,{...fields,channel_id:'D2'}),turn(3,{inbound_ts:'1.4',response_slack_timestamps:['1.3']})];
  const {daily}=await evaluate(memory(),rows,[],[],[],now);
  assert.equal(daily.receiptConflicts,1);
});

test('closed hourly bins update late outcomes, exclude partial hours, survive gaps, and roll off at two weeks',async()=>{
  const store=memory();
  const row=turn(250);
  const old={turns:3,expires:received+24*hour,private:'sensitive'};
  const lookup={started:received,status:'started',question:'sensitive'};
  const run=at=>evaluate(store,[row],[],[lookup],[old],at);
  const a=await run(now);
  assert.equal(a.current.hours,23);
  assert.equal(a.current.submitted,undefined);
  lookup.status='submitted'; lookup.sources=[['sensitive','secret']]; lookup.submittedAt=received+300;
  const b=await run(now+300000);
  assert.deepEqual(b.current,{hours:23,replies:1,fast:1,timed:1,turns:3,lookups:1,submitted:1,withSources:1,timedLookups:1,lookupMs:300});
  await evaluate(store,[],[],[],[],now);
  const c=await evaluate(store,[],[],[],[],now+168*hour);
  assert.deepEqual(c.previous,b.current);
  assert.equal(c.current.hours,23);
  assert.doesNotMatch(JSON.stringify(await store.read(historyKey)),/private|sensitive|secret|D1/);
  const e=await evaluate(store,[],[],[],[],now+337*hour);
  assert.equal(e.previous.replies,undefined);
  assert.ok(Object.keys((await store.read(historyKey)).bins).length<=336);
});

test('truncated history and still open hours do not become weekly evidence',async()=>{
  const rows=Array.from({length:250},()=>turn(200));
  const {daily,current,capped}=await evaluate(memory(),rows,[],[{status:'cancelled',started:now-1}],[],now);
  assert.ok(capped);
  assert.equal(daily.replies,250);
  assert.equal(daily.lookups,1);
  assert.deepEqual(current,{hours:1});
});

test('only approved evidence and verdicts reach storage, unknown and scoped replies stay distinct',async t=>{
  const old=process.env.ANTHROPIC_API_KEY;
  t.after(()=>{if(old)process.env.ANTHROPIC_API_KEY=old;else delete process.env.ANTHROPIC_API_KEY;});
  process.env.ANTHROPIC_API_KEY='test';
  const store=memory();
  const normal=turn(1000,{interaction_id:'secret',inbound_text:'Which day?',response_text:'Tomorrow.',
    metadata:{quality:{correction:true,privateField:true,linked:'private',verifiedTasks:1}}});
  const rows=[{...normal,inbound_text:'password is hidden'},{...normal,inbound_text:'rate details'},
    {...normal,response_kind:'scoped_reply'},{...normal,metadata:{file_count:2}},normal];
  const db={listSlackConversationAudit:async()=>rows,updateSlackConversationAudit:async(id,{metadata})=>{
    assert.equal(metadata.assessment.accurate,'unknown');
    assert.equal(metadata.assessment.private,undefined);
  }};
  let calls=0;
  const quality=interactionQuality({store,db,now:()=>now,financial:s=>s.includes('rate'),review:async s=>{
    calls++;
    assert.deepEqual(s.evidence,{correction:true,verifiedTasks:1});
    return {private:'sensitive',accurate:'secret',completed:'no',unwantedOffer:'yes',respectedPermissions:'no'};
  }});
  await quality.recordVoice({turns:4,lookupAudio:1,lookupSubmissions:2,private:'secret',quietTurns:-1});
  await quality.tick();
  const result=await store.read(reportKey);
  assert.equal(calls,1);
  assert.equal(result.reviewer,'reviewed');
  assert.equal(result.evaluation.daily.reviewed,1);
  assert.equal(result.evaluation.daily.socialConcerns,1);
  assert.equal(result.evaluation.daily.permissionConcerns,1);
  assert.equal(result.evaluation.daily.incomplete,1);
  assert.equal(result.evaluation.daily.lookupSubmissions,2);
  assert.equal(result.zoom.quietTurns,0);
  assert.doesNotMatch(JSON.stringify(result),/private|sensitive|secret|Which day|Tomorrow|hidden|rate details/);
  await quality.tick();
  assert.equal(calls,1);
  assert.equal((await store.read(reportKey)).reviewer,'idle');
});

function packet(level,ms=20) {
  const buf=Buffer.alloc(ms*48);
  for(let i=0;i<buf.length;i+=2)buf.writeInt16LE(level,i);
  return buf.toString('base64');
}
const audio={type:'session.output_audio.delta',delta:packet(900)};

test('live lookup timing ends before chat references and measures only subsequent audible output',async()=>{
  let clock=received;
  const store=memory();
  const floor=createVoiceFloor({send:()=>{},current:()=>true,now:()=>clock});
  const bridge=voiceLookup({bot:'private',store,scopeNow:()=>({revision:'r'}),available:()=>true,
    now:()=>clock,send:()=>{},logger:{},onSubmitted:floor.submitted,
    answer:async()=>{clock+=510;return {text:'sensitive',sources:[{resource:'wiki',documentId:'private'}]};},
    references:async()=>{clock+=800;}});
  floor.input(packet(800));floor.input(packet(0,1080));
  clock+=419;
  floor.output(audio);
  bridge.hear({type:'session.input_transcript.delta',delta:'Who approves?',start_ms:0,end_ms:800});
  await bridge.delegate({delegation:{id:'q',target:'client'}});
  floor.output({type:'session.output_transcript.delta',delta:'caption'});
  floor.output({...audio,delta:packet(0)});
  assert.equal(floor.stats.lookupSubmissions,1);
  assert.equal(floor.stats.lookupAudio,0);
  floor.output(audio);floor.output(audio);
  assert.equal(floor.stats.lookupAudio,1);
  assert.equal(floor.stats.onsetSamples,1);
  assert.equal(floor.stats.onsetFast,1);
  const {daily}=await evaluate(store,[],[],(await store.scan('lookup')).map(x=>x.value),[floor.stats],now);
  assert.equal(daily.lookupMs,510);
  assert.equal(daily.withSources,1);
  assert.doesNotMatch(JSON.stringify(daily),/private|sensitive|approves/);
});

test('mute, interruption, silent turns and session resets invalidate pending audio',()=>{
  let clock=received,quiet=false;
  const floor=createVoiceFloor({send:()=>{},current:()=>true,now:()=>clock,endTurn:()=>quiet?'quiet':undefined});
  const turn=()=>{floor.input(packet(900,120));floor.input(packet(0,1080));};
  turn();floor.submitted();floor.reset();floor.output(audio);
  turn();floor.submitted();turn();clock+=420;floor.output(audio);
  turn();floor.submitted();floor.suppress();floor.output(audio);
  quiet=true;turn();floor.output(audio);
  assert.equal(floor.stats.lookupAudio,0);
  assert.equal(floor.stats.onsetSamples,1);
  assert.equal(floor.stats.onsetFast,0);
  assert.equal(floor.stats.quietTurns,2);
});

test('dashboard handles sparse data, partial weeks and untrusted model fields',async()=>{
  const store=memory();
  await interactionQuality({db:{listSlackConversationAudit:async()=>[]},store,now:()=>now}).tick();
  const ctx={escHtml:String};
  vm.runInNewContext(fs.readFileSync(require.resolve('../../public/js/dashboard-slack-log.js'),'utf8'),ctx);
  const html=ctx.renderInteractionQuality(await store.read(reportKey));
  assert.match(html,/No sample/);
  assert.match(html,/Answer checks and feedback/);
  assert.match(html,/Onboarding replies/);
  const scoped=ctx.renderSlackConversation({metadata:{quality:{sourceConcern:true,scopedRepeat:true}}});
  assert.match(scoped,/Similar replies/);
  assert.match(scoped,/Check source match/);
  assert.match(html,/23 \/ 168/);
  assert.doesNotMatch(html,/undefined|NaN|Infinity/);
  assert.match(ctx.renderInteractionQuality({status:'pending'}),/Waiting/);
  const card=ctx.renderSlackConversation({metadata:{assessment:{accurate:'no',unwantedOffer:'no','<script>':'no'}}});
  assert.match(card,/Review suggested · Accuracy/);
  assert.doesNotMatch(card,/script|Unwanted offers/);
});

test('dashboard review filter stays local and includes only the selected judgments',async()=>{
  const list={setAttribute(){}},status={value:'completion'};
  const elements={'slack-log-list':list,'slack-log-status':status,'slack-log-summary':{}};
  const conversations=['no','unknown','yes'].map((completed,i)=>turn(100,{inbound_text:'case'+i,
    metadata:{assessment:{completed,unwantedOffer:i===2?'yes':'unknown'}}}));
  const ctx={URLSearchParams,AbortController,escHtml:String,document:{getElementById:id=>elements[id]},
    api:async path=>{
      assert.doesNotMatch(path,/status=/);
      return {ok:true,json:async()=>({conversations})};
    }};
  vm.runInNewContext(fs.readFileSync(require.resolve('../../public/js/dashboard-slack-log.js'),'utf8'),ctx);
  await ctx.loadSlackLog();
  assert.match(list.innerHTML,/case0/);
  assert.doesNotMatch(list.innerHTML,/case1|case2/);
  status.value='review';
  await ctx.loadSlackLog();
  assert.match(list.innerHTML,/case2/);
  assert.doesNotMatch(list.innerHTML,/case1/);
});

test('model outage leaves deterministic evidence and aggregate follow-through available',async t=>{
  const old=process.env.ANTHROPIC_API_KEY;
  t.after(()=>{if(old)process.env.ANTHROPIC_API_KEY=old;else delete process.env.ANTHROPIC_API_KEY;});
  process.env.ANTHROPIC_API_KEY='test';
  const store=memory();
  const db={listSlackConversationAudit:async()=>[turn(3010,{inbound_text:'Question',response_text:'Answer'})]};
  await store.update('collab:lookup:1',()=>({status:'started',started:received,expires:now+hour}));
  await interactionQuality({db,store,financial:()=>false,now:()=>now,review:async()=>{throw Error('sensitive');}}).tick();
  const r=await store.read(reportKey);
  assert.equal(r.reviewer,'unavailable');
  assert.equal(r.evaluation.daily.timed,1);
  assert.equal(r.followThrough.zoom.stalledLookups,1);
  assert.doesNotMatch(JSON.stringify(r),/sensitive|Question|Answer/);
});
