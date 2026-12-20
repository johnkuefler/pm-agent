'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createHmac}=require('node:crypto');
const {verifySlackRequest}=require('../../src/runtime/source-attestation');
const {fingerprint}=require('../../src/runtime/brain/agency-summary');
const {agencyDelivery}=require('../../src/runtime/brain/agency-delivery');
const {agencyHistory}=require('../../src/runtime/brain/agency-history');
const {accountKey}=require('../../src/runtime/brain/agency-access');
const {riskNote}=require('../../src/runtime/brain/social/briefs');
const {followThrough}=require('../../src/runtime/follow-through');
const {assignments,intent,statusFor}=require('../../src/surfaces/slack/assignments');
const {jobReceipts,requestJobId}=require('../../src/runtime/job-receipts');
const {render,failed}=require('../../src/surfaces/slack/job-outcome');
const {preference}=require('../../src/surfaces/slack/working-memory');

const now=Date.now();
const clock=()=>now;
function signed(text,overrides={}) {
  const e={type:'message',channel:'D1',channel_type:'im',user:'U1',ts:(now/1000).toFixed(6),text,...overrides};
  const body={team_id:'T1',event_id:'Ev1',event:e};
  const timestamp=String(Math.floor(now/1000)),rawBody=JSON.stringify(body);
  const signature='v0='+createHmac('sha256','fixture').update('v0:'+timestamp+':'+rawBody).digest('hex');
  return [e,verifySlackRequest({body,rawBody,timestamp,signature,signingSecret:'fixture'}).attestation,body];
}
function fixture(text='Could you pull together a briefing for Oak and Maple?'){
  const [e,proof]=signed(text);
  const states=new Map(),jobs=[],calls=[];
  const store={read:async k=>states.get(k),update:async(k,change)=>{
    const n=change(states.get(k));if(n)states.set(k,n);
    return {changed:!!n,value:states.get(k)};
  }};
  const clients=['Oak','Maple'].map((name,i)=>({id:i+1,name,aliases:[name]}));
  const briefs=clients.map(c=>{
    const sections=[{type:'teamwork',key:c.id,text:'Proof approved.',title:c.name,url:'https://team.example/'+c.id,at:now}];
    return {sections,summary:{text:'Ready for review.',refs:[0]},hash:fingerprint(sections),updated:now};
  });
  const f={e,proof,jobs,calls,states,store,clients,briefs,allowed:true,enabled:true};
  f.deps={requested:async()=>true,agency:{warm:async()=>{},clients:()=>clients,read:async id=>briefs[id-1]},store,
    bind:async origin=>({...origin,team:'T1',request_ts:e.ts}),authorized:async()=>f.allowed,
    queue:async job=>jobs.push({...job,connection_id:job.connectionId,tool_name:job.toolName}),
    history:async()=>[e],financial:t=>t.includes('$'),enabled:()=>f.enabled,clock,
    synthesize:async(name,pages,financial,signal,q)=>{calls.push([name,q]);return {text:'Proof approved.',refs:[0]};}};
  f.service=assignments(f.deps);
  f.run=async(route='portfolio')=>f.service.handle(await require('../helpers/appraised')(e,route),proof);
  return f;
}

test('signed DM assignment queues once, works after restart and returns one sourced result',async()=>{
  const f=fixture();
  const replies=await Promise.all(Array.from({length:12},()=>f.run()));
  assert.equal(replies.filter(Boolean).length,1);
  assert.equal(f.jobs.length,1);
  const job=JSON.parse(JSON.stringify(f.jobs[0]));
  assert.doesNotMatch(JSON.stringify(job),/Oak|Maple/);
  const worker=assignments(f.deps);
  job.result=await worker.execute(job);job.status='done';
  assert.equal(f.calls.length,0);
  assert.equal(await worker.validate(job),true);
  const {text}=render(job);
  assert.match(text,/Oak.*team\.example\/1.*Maple.*team\.example\/2/s);
  f.briefs[0].sections[0].text='source removed';
  assert.equal(await worker.validate(job),false);
});

test('a mistaken portfolio classification cannot by itself start background work',async()=>{
  const {briefingRequested}=require('../../src/surfaces/slack/turn');
  for(const verdict of ['none','unexpected','prepare']){
    const f=fixture(verdict==='prepare'?'Prepare a briefing for Oak and Maple':'Do not send a briefing for Oak and Maple');
    let reads=0;
    const service=assignments({...f.deps,agency:{...f.deps.agency,warm:async()=>{reads++;}},
      requested:text=>briefingRequested(text,async(_,init)=>{
        const body=JSON.parse(init.body);
        assert.equal(body.store,false);
        assert.equal(body.messages[1].content,text);
        return {ok:true,json:async()=>({choices:[{finish_reason:'stop',message:{content:JSON.stringify({intent:verdict})}}]})};
      })});
    await service.handle(await require('../helpers/appraised')(f.e,'portfolio'),f.proof);
    assert.equal(reads,verdict==='prepare'?1:0);
    assert.equal(f.jobs.length,reads);
  }
});

test('targeted research uses bounded per-client synthesis and never passes a request to a write tool',async()=>{
  const f=fixture('Prepare a report for Oak, Maple: which proof is ready?');
  await f.run();
  const result=await f.service.execute(f.jobs[0]);
  assert.deepEqual(f.calls,[['Oak','which proof is ready'],['Maple','which proof is ready']]);
  assert.equal(result.inputs.length,2);
  assert.equal(f.jobs.length,1);
});

test('no assignment from private artifacts, side chat, ambient channels, quoted text, stale edits or a bare yes',async()=>{
  for(const text of ['yes','Thanks Nora!','Can you update the task for Oak and Maple?',
    'Someone said "prepare a briefing for Oak and Maple"','I already asked Lee for a briefing for Oak and Maple',
    'Please don’t send a briefing for Oak and Maple','What’s on my calendar?']){
    const f=fixture(text);assert.equal(await f.run('general'),null);assert.equal(f.jobs.length,0);
  }
  for(const change of [{bot_id:'B1'},{files:[{}]},{channel_type:'mpim'},{channel_type:'channel'},
    {thread_ts:'100.1'},{subtype:'message_changed'},{text:'Prepare a briefing for Oak and Elm'}]){
    const f=fixture();Object.assign(f.e,change);await f.run();assert.equal(f.jobs.length,0);
  }
  const f=fixture();await f.service.handle(f.e,null);assert.equal(f.jobs.length,0);
});

test('unclear scope, changed request, access loss, financial leakage and missing evidence fail closed',async()=>{
  for(const text of ['Prepare a report for Oak and Missing','Prepare a report for A, B, C, D, E, F']){
    const f=fixture(text);assert.ok(await f.run());assert.equal(f.jobs.length,0);
  }
  for(const change of [f=>f.e.edited={},f=>f.e.text='Different',f=>f.e.user='U2',f=>f.allowed=false,f=>f.enabled=false]){
    const f=fixture();await f.run();const job=f.jobs[0];job.result=await f.service.execute(job);job.status='done';
    change(f);assert.equal(await f.service.validate(job),false);await assert.rejects(f.service.execute(job));
  }
  const f=fixture();await f.run();
  f.briefs[0].summary.text='Budget $100';f.briefs[1].summary.text='<!channel> look';
  await assert.rejects(f.service.execute(f.jobs[0]));
});

test('progress reports distinguish delivered results from finished work without a receipt',async()=>{
  const row={created_at:new Date(),status:'done',delivery:{state:'delivered'}};
  const db={q:async sql=>({rows:sql.includes('jobs')?[row]:[]})};
  assert.match(await statusFor(db,{}),/caught up/);
  row.delivery.state='unconfirmed';
  assert.match(await statusFor(db,{}),/delivery unconfirmed/);
  row.status='failed';row.delivery.state='delivered';
  assert.match(await statusFor(db,{}),/could not verify completion/);
});
test('requester-only progress and commitments use verified metadata without transcript content',async()=>{
  for(const q of ['Nora, what do you still owe me?', 'What are you working on for me?', 'Show my pending requests'])assert.ok(intent(q,"commitments").status);
  const db={q:async(sql,args)=>{
    assert.deepEqual(args.slice(0,2),['T1','U1']);
    if(sql.includes('jobs')){assert.equal(args[2],'D1');return {rows:[{created_at:new Date(),status:'running',args:'secret'}]};}
    return {rows:[{state:'verified',due:'2026-12-14',notice:'secret',delivery:'unconfirmed'}]};
  }};
  const text=await statusFor(db,{team:'T1',requester:'U1',channel:'D1'});
  assert.match(text,/running.*Zoom task.*due 2026-12-14.*receipt not confirmed/s);
  assert.doesNotMatch(text,/secret/);
});

test('job identity survives argument reordering but separates speakers and deliberate later requests',()=>{
  const o={team:'T',channel:'D',requester:'U',request_ts:'21.1'};
  const id=requestJobId(o,'C','T',{x:1,y:2});
  assert.equal(id,requestJobId(o,'C','T',{y:2,x:1}));
  for(const change of [{requester:'other'},{channel:'different'},{request_ts:'22.1'}])
    assert.notEqual(id,requestJobId({...o,...change},'C','T',{x:1,y:2}));
});

test('workers claim delivery before sending and never replay on an ambiguous result or receipt write failure',async()=>{
  for(const outcome of ['retry','unconfirmed','delivered','crash','revoked','timeout']){
    let time=now,sends=0,state={state:'ready'};
    const db={DB_SCHEMA:'test',q:async(sql,args)=>{
      if(sql.startsWith('SELECT'))return {rows:[{id:'a'}]};
      if(sql.includes('RETURNING')){
        if(!['ready','retry'].includes(state.state)||state.after>time)return {rows:[]};
        state={state:'sending',attempt:(state.attempt||0)+1};return {rows:[{delivery:state}]};
      }
      if(outcome==='crash')throw Error('receipt storage unavailable');
      state=JSON.parse(args[1]);
    }};
    const start=()=>jobReceipts({db,now:()=>time,render:()=>({text:'result'}),validate:async()=>outcome!=='revoked',
      dispatch:async()=>{sends++;if(outcome==='timeout')throw Error('timeout');return {state:outcome};}});
    await Promise.allSettled(Array.from({length:12},()=>start().deliver('a')));
    for(let i=0;i<5;i++){time+=180000;await start().recover();}
    assert.equal(sends,outcome==='retry'?3:outcome==='revoked'?0:1);
    assert.equal(state.state,({crash:'sending',timeout:'unconfirmed',revoked:'withheld',retry:'failed'})[outcome]||outcome);
  }
});

test('a lost Slack acknowledgment can only repair the exact pending delivery once',async()=>{
  for(const ts of ['10.123',undefined]){
    const delivery={state:'sending',receiptId:'id',attempt:1};
    let saved;
    const db={DB_SCHEMA:'test',q:async(sql,args)=>{
      if(sql.startsWith('SELECT id,origin'))return {rows:[{id:'x',delivery}]};
      if(sql.startsWith('SELECT'))return {rows:[]};
      assert.match(sql,/delivery=\$3::jsonb/);
      assert.deepEqual(JSON.parse(args[2]),delivery);
      saved=JSON.parse(args[1]);
    }};
    await jobReceipts({db,reconcile:async()=>ts,dispatch:()=>assert.fail()}).recover();
    assert.equal(saved.state,ts?'delivered':'unconfirmed');
    assert.equal(saved.receiptId,undefined);
  }
});
test('quality reconciliation separates silence, missed turns, lookup stalls and uncertain receipts without content',()=>{
  const states=['received','received','processing','delivered','no_response_needed','intentionally_skipped','superseded','failed','unconfirmed'];
  const rows=states.map((handling_status,i)=>({handling_status,received_at:new Date(now-200000),channel_type:i?'im':'mpim',inbound_text:'secret'}));
  const stats=followThrough(rows,[{status:'started',started:now-70000},{status:'cancelled'}],
    [{status:'running',created_at:new Date(now-700000)},{status:'done',delivery:{state:'unconfirmed'}}],
    [{state:'queued'},{state:'verified',delivery:'unconfirmed'}],now);
  assert.deepEqual(stats.slack,{unanswered:1,stalled:1,failed:1,unconfirmed:1,unverified:0});
  assert.equal(stats.zoom.stalledLookups,1);assert.equal(stats.zoom.missingReceipt,1);
  assert.equal(stats.work.late,1);assert.equal(stats.work.unconfirmed,1);
  assert.doesNotMatch(JSON.stringify(stats),/secret/);
});

test('a documented blocker can be mentioned once, never as a separate ping or in a shared audience',async()=>{
  const f=fixture();const sent=[];
  const section=f.briefs[0].sections[0];
  Object.assign(section,{blocked:true,blocker:{name:'Print proof',id:'123'}});
  const service=agencyDelivery({briefs:{...f.deps.agency,client:()=>f.clients[0]},
    access:{slackAudience:async()=>['U1']},store:f.store,financial:f.deps.financial,serialize:(_,fn)=>fn(),
    botId:()=> 'B1',slackScopeNow:()=>null,workspace:()=> 'T1',post:async(_,msg)=>{sent.push(msg);return {ok:true};}});
  const old=[process.env.NORA_AGENCY_BRIEFS,process.env.NORA_KNOWLEDGE_ENABLED];
  try {
    process.env.NORA_AGENCY_BRIEFS=process.env.NORA_KNOWLEDGE_ENABLED='1';
    for(let i=0;i<3;i++){
      const [,proof,body]=signed('Catch me up on Oak',{ts:String(now/1000+i)});
      await require('../helpers/appraised')(body.event,'brief','overview');
      await service.inbound(body,proof);
    }
    assert.equal(sent.length,3);assert.equal(sent.filter(t=>t.includes('Print proof')).length,1);
    const shared=await service.respond('Catch me up on Oak',f.clients[0],async()=>({staff:true,channel:true}),null,null,{detail:'overview'});
    assert.doesNotMatch(shared.text,/Print proof/);
  }finally{
    ['NORA_AGENCY_BRIEFS','NORA_KNOWLEDGE_ENABLED'].forEach((name,i)=>{if(old[i]===undefined)delete process.env[name];else process.env[name]=old[i];});
  }
});

test('a meeting concern requires attendee evidence, explicit initiative, freshness and meeting prep',async()=>{
  const quote='We might need a second proof.';
  const notes={status:'ready',result:{summary:'Discussed proof.',risks:[{quote,source_index:0}]}};
  const attendance={id:'call',verified:true,accounts:['z'],refreshAfter:now+60000};
  const store={scan:async kind=>kind==='attendance'?[{value:attendance}]:[{key:accountKey('z'),value:{user:'U1'}}],
    read:async k=>k===accountKey('z')?{user:'U1'}:attendance};
  const db={getState:async()=>({notes,bot_id:'call'}),getTranscript:async()=>({ended:new Date(now).toISOString(),transcript:[{text:quote}]})};
  const history=agencyHistory({db,store,financial:()=>false});
  assert.deepEqual(await history.pages([{id:'call'}],['U1','guest']),[]);
  const pages=await history.pages([{id:'call'}],['U1']);
  const summary={text:'The proof is ready.',refs:[0]};
  const helpful=preference('flag risks for me',()=>false);
  const minimal=preference('stop nudging me',()=>false);
  assert.ok(riskNote(pages,summary,null,helpful,true,now).text.includes(quote));
  assert.equal(riskNote(pages,summary,null,minimal,true,now),null);
  assert.equal(riskNote(pages,summary,null,helpful,false,now),null);
  assert.equal(riskNote(pages,summary,null,helpful,true,now+8*86400000),null);
  notes.result.risks[0].quote='Invented';
  assert.equal((await history.pages([{id:'call'}],['U1']))[0].riskQuote,undefined);
});

test('commitment dates stay attached to the requester, never parsed from quoted research material',async()=>{
  const f=fixture('Prepare a report for Oak and Maple by 2099-01-04 at 14:00 CT: which proof is ready?');
  await f.run();assert.equal(f.jobs[0].origin.due_at,'2099-01-04T20:00:00.000Z');
  assert.equal(f.jobs[0].origin.requester,'U1');
  assert.ok(intent('Prepare a briefing for Oak and Maple by 2027-02-29','portfolio').invalid);
  assert.ok(intent('Prepare a report for Oak and Maple by 2027-03-14 at 02:30 CT','portfolio').invalid);
  assert.equal(intent('Prepare a briefing for Oak and Maple: is this due by 2027-01-01?','portfolio').due,undefined);
  const past=fixture('Prepare a report for Oak and Maple by 2020-01-02');
  assert.match(await past.run(),/future date/);assert.equal(past.jobs.length,0);
});

test('a review pass prioritizes repairs without adding reviews, reminders, or raw content to the report',async t=>{
  const old=process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY='fixture';
  t.after(()=>{if(old)process.env.ANTHROPIC_API_KEY=old;else delete process.env.ANTHROPIC_API_KEY;});
  const {interactionQuality,reportKey}=require('../../src/runtime/interaction-quality');
  const f=fixture();const calls=[];
  const normal={interaction_id:'1',received_at:new Date(),handling_status:'delivered',response_kind:'message',
    inbound_text:'Which day?',response_text:'Monday.'};
  const repair={...normal,interaction_id:'2',inbound_text:'I meant the other deliverable',metadata:{quality:{correction:true}}};
  const db={listSlackConversationAudit:async()=>[normal,repair],updateSlackConversationAudit:async id=>assert.equal(id,'2')};
  f.store.scan=async()=>[];
  await interactionQuality({db,store:f.store,financial:()=>false,review:async sample=>{
    calls.push(sample.question);return {recovered:'unknown'};
  }}).tick();
  assert.deepEqual(calls,[repair.inbound_text]);
  assert.doesNotMatch(JSON.stringify(f.states.get(reportKey)),/deliverable|Monday/);
});

test('a successful brief cannot be followed by a second error message on a bookkeeping failure',async t=>{
  const f=fixture(),sent=[];
  for(const k of ['NORA_AGENCY_BRIEFS','NORA_KNOWLEDGE_ENABLED']){
    const old=process.env[k];process.env[k]='1';
    t.after(()=>{if(old)process.env[k]=old;else delete process.env[k];});
  }
  const service=agencyDelivery({briefs:{...f.deps.agency,client:()=>f.clients[0]},
    access:{slackAudience:async()=>['U1']},store:f.store,financial:f.deps.financial,serialize:(_,fn)=>fn(),
    botId:()=> 'B1',slackScopeNow:()=>null,workspace:()=> 'T1',post:async(_,msg)=>{sent.push(msg);return {ok:true};},
    reviews:{remember:async()=>{throw Error('storage unavailable');}}});
  const [,proof,body]=signed('Catch me up on Oak');
  await require('../helpers/appraised')(body.event,'brief','overview');
  await service.inbound(body,proof);await service.inbound(body,proof);
  assert.equal(sent.length,1);assert.match(sent[0],/Ready for review/);
});

test('a blocker can replace a routine sample row but never a deadline or a private record',async t=>{
  const old=process.env.TEAMWORK_BASE_URL;
  process.env.TEAMWORK_BASE_URL='https://team.example';
  t.after(()=>{if(old)process.env.TEAMWORK_BASE_URL=old;else delete process.env.TEAMWORK_BASE_URL;});
  const tasks=Array.from({length:9},(_,i)=>({id:i+1,tasklistId:2,isPrivate:i===6,
    status:i>=6?'blocked':'active',name:i===6?'Restricted':'Item '+(i+1),dueDate:'2099-01-0'+(i+1)}));
  const agency=require('../../src/runtime/brain/agency-brief').agencyBriefs({financial:()=>false,
    twGet:async()=>({tasks,included:{tasklists:{2:{projectId:5,isPrivate:false}}}})});
  const read=async (q,detail)=>(await agency.currentSections([{type:'teamwork',key:5}],
    {name:'Oak',projects:[{id:5,name:'Proofs'}]},undefined,q,null,detail))[0];
  const overview=await read('Catch me up');
  assert.equal(overview.blocker.id,'8');
  assert.equal(overview.text.split('\n').length,6);
  assert.doesNotMatch(overview.text,/Restricted/);
  assert.match(overview.text,/Item 8/);
  const deadline=await read('What is due next?','deadline');
  assert.equal(deadline.nextDue.id,'1');
  assert.doesNotMatch(deadline.text,/Restricted|Item 8/);
});

test('a transport response or unverified action cannot complete a move, recording or briefing',()=>{
  for(const result of [null,{error:'failed'},{ok:false},{success:false},{verified:false},{isError:true}])
    assert.equal(failed({},result),true);
  const move=require('../../src/integrations/teamwork-subtask-move');
  const task={connection_id:move.NATIVE_CONNECTION,tool_name:move.MOVE_TOOL};
  assert.equal(failed(task,{message:'done'}),true);
  assert.equal(failed(task,{verified:true}),false);
  assert.equal(failed({connection_id:'native-nora-video',tool_name:'private_video_draft'},{message:'draft'}),true);
  assert.equal(failed({connection_id:'native-nora-brief',tool_name:'portfolio_brief'},{text:'draft'}),true);
});
