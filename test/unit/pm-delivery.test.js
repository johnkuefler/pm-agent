'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {build,classify,settings}=require('../../src/runtime/pm/delivery');
const {calendarDays,capacity,loadCapacity}=require('../../src/runtime/pm/capacity');
const {eligible,perform}=require('../../src/runtime/pm/operations');
const {meetingService}=require('../../src/surfaces/meeting/meeting-service');
const sessions=require('../../src/runtime/pm/sessions');
const {keyFor}=require('../../src/runtime/collaboration-store');
const {allowedNow,bind}=require('../../src/runtime/pm/effects');
const {DAY}=require('../../src/runtime/pm/planning');
const {key}=require('../../src/runtime/pm/manager');
const {deterministicEventId}=require('../../src/integrations/google-calendar-tools');
process.env.TEAMWORK_BASE_URL='https://agency.teamwork.com';
const now=Date.parse('2026-12-15T16:00:00Z');
const signal=AbortSignal.timeout(60000);
const c={project:'1',nora:'2',person:'3',team:'T1',sponsor:'U3',lists:['4'],privateLists:['5'],
  timezone:'America/Chicago',mode:'acting',maxWrites:3,allow:[]};
c.delivery=settings(c,{worker:'3',workLists:['4'],qaLists:['5'],watchLists:['9'],meetings:true});
const mail='person@limelightmarketing.com';
const actor={person:{id:3,email:mail}};
const clear={busy:[],errors:[]};
const slot={start:'2026-12-16T16:00:00.000Z',end:'2026-12-16T16:20:00.000Z'};
const task=(id,extra={})=>({id,list:'5',owners:[],predecessors:[],done:false,minutes:60,title:'Test '+id,
  description:'',due:null,changed:'2026-12-11T12:00:00Z',...extra});
function sample(){
  return {c,now,signal,receipts:[],sources:[],financial:()=>false,
    snap:{base:{today:'2026-12-15',project:{id:'1',name:'Project',end:'2026-12-30'},milestones:[],comments:[],
      tasks:[task('6',{list:'4',minutes:0}),task('7',{list:'4',owners:['8'],due:'2026-12-17'}),task('10',{list:'9'})]},
      restricted:{tasks:[task('11'),task('12'),task('13')],comments:[]},permissions:{'edit-all-tasks':'1'},raw:new Map()},
    analysis:{order:['6','7','10','11','12','13'],qa:{}},capacity:{revision:'v',calendar:[
      {day:'2026-12-16',minutes:120,slot},{day:'2026-12-17',minutes:120}]}};
}
test('delivery grants bind one worker and only enumerated lists',()=>{
  for(const override of [{worker:'8'},{worker:'2'},{qaLists:['4']},{workLists:['5']},{maxOpen:20},{dailyMinutes:-1}])
    assert.throws(()=>settings(c,{...c.delivery,...override}));
  assert.equal(settings(c,null),undefined);
});
test('capacity skips weekends, blocks appointment conflicts and reserves already committed time',()=>{
  const days=calendarDays('2026-12-18','2026-12-21',c.timezone);assert.equal(days.length,2);
  const owner={errors:[],busy:[{start:'2026-12-18T15:00Z',end:'2026-12-18T17:00Z'}]};
  const bot={errors:[],busy:[{start:'2026-12-18T17:00Z',end:'2026-12-18T18:00Z'}]};
  const tasks=[{id:200,assignees:[{id:3,type:'users'}],estimateMinutes:260,dueDate:'2026-12-18'}];
  const input={days,calendars:{[mail]:owner,primary:bot},mail,person:'3',tasks,now,limit:120};
  const free=capacity(input).calendar;
  assert.equal(free[0].minutes,40);assert.equal(free[0].slot.start,'2026-12-18T18:00:00.000Z');
  assert.equal(free[1].minutes,120);
  assert.throws(()=>capacity({...input,calendars:{primary:clear}}),/calendar_unavailable/);
  assert.throws(()=>capacity({...input,person:'8'}),/workload_scope/);
});
test('calendar input is verified and cross-project titles stay out of the plan',async()=>{
  const deps={twGet:async path=>{
    assert.match(path,/responsiblePartyIds=3/);
    return {tasks:[{id:10,name:'Confidential',dueDate:'2026-12-18',assignees:[{id:3,type:'users'}]}]};
  },calendar:async(kind,req)=>{
    assert.equal(kind,'calendar_get_free_busy');assert.deepEqual(req.attendee_emails,[mail]);
    return {calendars:{primary:clear,[mail]:clear}};
  }};
  const output=await loadCapacity({...sample(),deps,actor});
  assert.doesNotMatch(JSON.stringify(output),/Confidential|limelight/);
  await assert.rejects(loadCapacity({...sample(),deps,actor:{person:{id:8,email:mail}}}),/identity/);
});
test('read-only organizer uses worker free/busy exclusively, never staff invitation authority',async t=>{
  const old=process.env.MCP_CREDENTIALS_ENCRYPTION_KEY;
  t.after(()=>{if(old)process.env.MCP_CREDENTIALS_ENCRYPTION_KEY=old;else delete process.env.MCP_CREDENTIALS_ENCRYPTION_KEY;});
  const secret=process.env.MCP_CREDENTIALS_ENCRYPTION_KEY='test-only'.repeat(5);
  const hash=require('../../src/integrations/requester-calendar-auth').digest(mail),who=c.team+'/'+c.sponsor;
  const credential=require('../../src/mcp/manager').credentialCipher(secret).seal({hash,actor:who,token:'dummy'});
  const store={read:async k=>k===keyFor('calendaraccount',[who,hash])?{credential}:null};
  const http={post:async()=>({data:{access_token:'test'}}),request:async req=>{
    assert.equal(req.url,'https://www.googleapis.com/calendar/v3/freeBusy');
    assert.deepEqual(req.data.items,[{id:'primary'}]);
    return {data:{calendars:{[mail]:clear}}};
  }};
  const state=()=>({google_email:'nora@limelightmarketing.com',oauth_refresh_token:'dummy',recall_calendar_id:'fake'});
  const calendar=sessions.calendarTools(async()=>assert.fail(),state,http,store);
  const args={...sample(),actor:{...actor,hash},deps:{twGet:async()=>({tasks:[]}),calendar}};
  const result=await loadCapacity(args);
  assert.equal(result.invites,false);assert(result.calendar.some(d=>d.minutes>0));assert(result.calendar.every(d=>!d.slot));
  await assert.rejects(calendar('calendar_create_event',{}),/calendar_transport/);
  await assert.rejects(loadCapacity({...args,actor:{...actor,hash:'unverified'}}),/calendar_identity/);
  await assert.rejects(loadCapacity({...args,c:{...c,sponsor:'U9'}}),/calendar_unavailable/);
});
test('verified organizer supports primary aliases and actual mutual openings',async()=>{
  const mailbox='nora@limelightmarketing.com';
  const state=()=>({google_email:mailbox,oauth_refresh_token:'dummy',recall_calendar_id:'fake',
    oauth_scopes:['calendar.events','calendar.events.freebusy'].map(s=>'https://www.googleapis.com/auth/'+s)});
  const calendar=sessions.calendarTools(async()=>'test',state,{request:async()=>({data:{calendars:{[mailbox]:clear,[mail]:clear}}})});
  const result=await loadCapacity({...sample(),actor,deps:{twGet:async()=>({tasks:[]}),calendar}});
  assert(result.invites);assert(result.calendar.some(d=>d.slot));
});
test('ranked delivery plan limits WIP, unestimated intake, other owners and watch lists',()=>{
  const s=sample();s.snap.base.tasks.push(task('14',{list:'4',minutes:0}));
  s.analysis.order.unshift('14');
  const p=build(s);assert.equal(p.actions.length,3);
  assert.deepEqual(p.actions.map(a=>a.task),['14','11','12']);
  assert(p.actions.every(a=>a.person==='3'));
  assert.equal(p.actions[0].due,null);
  assert.equal(p.rows.find(r=>r.task==='7').state,'existing_owner');
  assert.equal(p.rows.find(r=>r.task==='10').state,'planned');
  s.snap.restricted.tasks[0].owners=['3'];s.snap.restricted.tasks[0].due='2026-12-16';
  s.receipts=[{kind:'allocate',status:'verified',task:'11',due:'2026-12-16'}];
  assert(build(s).actions.length<=2);
});
test('review handoffs stay open without consuming assignments, forecasts, check-ins or meetings',async()=>{
  const s=sample();
  const review={key:'8/7',name:'Awaiting customer validation'},active={key:'8/9',name:'Corrections requested'};
  s.snap.base.tasks=[];
  const [a,b,d]=s.snap.restricted.tasks;
  a.stages=b.stages=[review];d.stages=[active];
  b.owners=['3'];b.due='2026-12-11';
  s.receipts=[{kind:'checkin',task:b.id,status:'verified',at:now-2*DAY}];
  s.infer=async(_,input)=>{
    assert.deepEqual(input.tasks[0].stages,a.stages);
    return {order:[a.id,b.id,d.id],workStages:[active.key],qa:[],follow:b.id,session:b.id};
  };
  const run=async()=>build({...s,analysis:await classify(s)});
  const p=await run();
  assert.equal(p.counts.monitoring,2);
  assert.equal(p.counts.capacityGap,0);
  assert.deepEqual(p.actions.map(v=>[v.kind,v.task]),[['allocate',d.id]]);
  d.predecessors=[a.id];assert.equal((await run()).counts.blocked,1);
  d.predecessors=[];d.stages=[review,active];
  const held=await run();
  assert.equal(held.outcome,'in_progress');assert.deepEqual(held.actions,[]);
  s.prior=held.analysis;a.stages=[active];
  assert.deepEqual((await run()).actions.map(v=>v.task),[a.id]);
  a.stages=null;
  assert.equal((await run()).counts.unknownStage,1);
  s.infer=async()=>({order:['11','12','13'],qa:[],follow:b.id});
  assert.deepEqual((await run()).actions,[]);
});
test('cycles, dependencies, insufficient capacity, hidden work and changed dates cannot trigger blind edits',()=>{
  const s=sample();const [a,b,d]=s.snap.restricted.tasks;
  a.predecessors=['12'];b.predecessors=['11'];d.hiddenDependency=true;
  const p=build(s);assert(p.counts.blocked>=2);assert(!p.actions.some(x=>x.privateTask));
  s.capacity.calendar=[];assert(build(s).counts.capacityGap>0);
  a.owners=['3'];a.predecessors=[];a.due='2026-12-11';
  assert.equal(build(s).rows.find(x=>x.task==='11').state,'overdue');
  s.capacity=sample().capacity;s.receipts=[{status:'verified',kind:'allocate',task:'11',due:a.due}];
  assert(build(s).actions.some(v=>v.kind==='reschedule'));
  a.due='2026-12-12';assert(!build(s).actions.some(v=>v.kind==='reschedule'));
});
test('QA requires current exact owner evidence, independent review and post-close regression proof',async()=>{
  const s=sample(),t=s.snap.restricted.tasks[0];t.owners=['3'];t.due='2026-12-16';
  const note={id:'55',task:'11',text:'Retested successfully and accepted',author:'3',at:'2026-12-14T16:00Z'};
  s.snap.restricted.comments=[note];
  const q={task:'11',stage:'accepted',comment:'55',quote:note.text};
  let vote='accepted';
  s.infer=async(_,input)=>input.report?{result:vote}:{order:['11'],qa:[q]};
  const check=async()=>build({...s,analysis:await classify(s)}).actions.map(v=>v.kind);
  assert.deepEqual(await check(),['qa_pass']);
  note.incomplete=true;assert.deepEqual(await check(),[]);delete note.incomplete;
  s.receipts=[{task:'11',at:now,kind:'qa_return',status:'verified'}];
  assert.deepEqual(await check(),[]);s.receipts=[];
  vote='unknown';assert.deepEqual(await check(),[]);
  vote='accepted';note.author='8';assert.deepEqual(await check(),[]);
  note.author='3';q.quote='Invented';assert.deepEqual(await check(),[]);
  q.quote=note.text;s.snap.restricted.comments.push({...note,id:'56',at:'2026-12-14T18:00Z',text:'New failure'});
  assert.deepEqual(await check(),[]);
  s.snap.restricted.comments.pop();t.done=true;t.completedAt='2026-12-15T14:00Z';
  q.stage=vote='failed';q.quote=note.text='Regression confirmed';assert.deepEqual(await check(),[]);
  note.at='2026-12-15T14:30Z';assert.deepEqual(await check(),['qa_return']);
});
test('retest asks for a result, not another assignment, and meeting waits for an unanswered attempt',()=>{
  const s=sample(),t=s.snap.restricted.tasks[0];t.owners=['3'];t.due='2026-12-17';
  s.analysis={order:['11'],qa:{11:{stage:'retest'}},follow:'11',session:'11'};
  assert.match(build(s).actions.find(v=>v.kind==='checkin').text,/retest/);
  s.receipts=[{kind:'checkin',task:'11',status:'verified',at:now-2*DAY}];
  const session=build(s).actions.find(a=>a.kind==='session');assert.deepEqual(session.slot,slot);
  t.changed=new Date(now).toISOString();assert(!build(s).actions.some(a=>a.kind==='session'));
  assert(!allowedNow({config:c,receipts:[{kind:'session',at:now-6*DAY}]},bind(c,session,'r',true),now));
});
test('delivery readiness requires all deliverables and milestones and never archives the project',()=>{
  const s=sample();
  for(const t of [...s.snap.base.tasks,...s.snap.restricted.tasks])t.done=true;
  assert.equal(build(s).outcome,'ready_for_signoff');
  s.snap.base.milestones=[{done:false}];assert.equal(build(s).outcome,'in_progress');
  s.snap.base.milestones=[];s.receipts=[{kind:'allocate',task:'11',status:'verified'}];
  assert.equal(build(s).counts.pendingQA,1);assert.equal(build(s).outcome,'in_progress');
});
function provider(){
  const {snap}=sample();
  let raw={id:11,tasklistId:5,assignees:[],isPrivate:2,lockdown:{id:71},sequenceId:null,updatedAt:'v',
    status:'new',userPermissions:{canEdit:true,canComplete:true,canReopen:true}};
  const list={id:5,isPrivate:true,projectId:1,lockdown:{id:71}};
  snap.raw.set('11',structuredClone(raw));
  const calls=[];
  const get=async path=>path.includes('/people/')?{people:[{id:3,permissions:{'can-be-assigned-to-tasks-and-milestones':1}}]}:
    {task:structuredClone(raw),included:{tasklists:{5:list}}};
  const send=async(method,path,body)=>{
    calls.push(method);
    if(path.endsWith('complete.json')){
      const done=!path.endsWith('uncomplete.json');
      raw.status=done?'completed':'new';raw.completedAt=done?'2026-12-15':null;
    }else{
      assert.equal(body['todo-item']['responsible-party-id'],'3');
      assert.equal(body['todo-item']['due-date'],'20261216');
      raw.assignees=[{type:'users',id:3}];raw.dueDate='2026-12-16';
    }
  };
  return {list,raw,calls,args:{a:bind(c,{kind:'allocate',task:'11',person:'3',privateTask:true,due:'2026-12-16'},'v',true),
    c,snapshot:snap,client:{get,send},signal,now,before:async fn=>{await fn();calls.push('before');}}};
}
test('private task mutation uses the inherited list grant and readback, never widens the ACL',async()=>{
  const p=provider();assert.equal((await perform(p.args)).status,'verified');
  assert.deepEqual(p.calls,['before','put']);
  for(const mutate of [p=>p.list.lockdown.id=72,p=>p.raw.updatedAt='edited',p=>p.raw.sequenceId=4,
    p=>p.args.a.person='7',p=>p.args.snapshot.restricted.tasks[0].owners=['8']]){
    const v=provider();mutate(v);await assert.rejects(perform(v.args));assert.deepEqual(v.calls,[]);
  }
});
test('QA close and reopen require the precise current owner comment and a verified result',async()=>{
  for(const kind of ['qa_pass','qa_return']){
    const {args,raw,calls}=provider();
    const done=kind==='qa_return';
    Object.assign(raw,{status:done?'completed':'new',completedAt:done?'2026-12-12':null,assignees:[{type:'users',id:3}]});
    Object.assign(args.snapshot.restricted.tasks[0],{done,owners:['3']});
    args.a={...args.a,kind,due:null,comment:'55'};
    assert.throws(()=>eligible(args.a,c,args.snapshot),/qa_evidence/);
    args.snapshot.restricted.comments=[{task:'11',author:'3',id:'55'}];
    assert.equal((await perform(args)).status,'verified');assert.deepEqual(calls,['before','put']);
  }
});

function setup(){
  const records=new Map();
  const store={read:async k=>structuredClone(records.get(k)),
    scan:async tag=>[...records.entries()].filter(([k])=>k.startsWith('collab:'+tag+':')).map(([key,value])=>({key,value})),
    update:async(k,fn)=>{
      const v=fn(structuredClone(records.get(k)));
      if(v)records.set(k,v);
      return {changed:!!v,value:structuredClone(records.get(k))};
    }};
  records.set(key('1'),{config:c,owner:'2'});
  const events=[],calls=[],left=[];
  const url='https://meet.google.com/abc-defg-hij';
  const deps={store,authorized:()=>true,access:{verifiedStaff:async()=>[actor]},financial:()=>false,
    slack:async()=>({channel:{id:'D1'}}),
    calendar:async(name,input,ref)=>{
      assert.equal(name,'calendar_create_event');assert.deepEqual(input.attendee_emails,[mail]);
      assert.equal((Date.parse(input.end)-Date.parse(input.start))/60000,20);
      const event={id:deterministicEventId(ref,input),meeting_url:url,attendees:[{email:mail}]};
      events.push(event);return {verified:true,event};
    }};
  deps.meetings=meetingService({store,now:()=>now,authorized:deps.authorized,notify:async()=>{},
    join:async m=>{calls.push(m);return 'bot';},leave:async b=>left.push(b),onMute:async()=>{}});
  const args={...sample(),a:{key:'r1',slot,task:'11'},deps,before:async()=>{}};
  return {args,events,calls,left,records,url};
}
test('a scheduled Google Meet and duplicate Recall webhook share one participant, cancellation releases it',async()=>{
  const {args,calls,events,left,url}=setup();
  const r=await sessions.book(args);
  assert.equal(r.status,'verified');assert.equal(events.length,1);
  assert.equal(calls.length,1);assert.equal(calls[0].mode,'conversation');assert.equal(calls[0].muted,false);
  const ev={id:'recall',raw:{id:r.receipt,attendees:[{email:mail}]},start_time:slot.start,meeting_url:url};
  assert(await sessions.onCalendar(ev,args.deps));
  assert.equal(calls.length,1);assert.equal(calls[0].origin.pmProject,'1');
  assert.equal(await sessions.onCalendar({...ev,raw:{id:'another'}},args.deps),false);
  await sessions.onCalendar({id:'recall',cancelled:true},args.deps);
  assert.deepEqual(left,['bot']);
  await assert.rejects(sessions.book(args),/duplicate_session/);
  assert.equal(events.length,1);
});
test('out-of-scope links, expanded audiences, long sessions and a different mailbox fail closed',async()=>{
  for(const link of ['http://meet.google.com/abc-defg-hij','https://meet.google.com.attacker.invalid/abc-defg-hij','https://meet.google.com/abc-defg-hij?x=1'])
    assert.equal(sessions.meetLink(link),null);
  const {args,calls,events,left,url}=setup();
  const bad={...args,a:{...args.a,slot:{...slot,end:'2026-12-16T16:30:00Z'}}};
  await assert.rejects(sessions.book(bad),/meeting_scope/);assert.equal(events.length,0);
  const result=await sessions.book(args);
  await sessions.attach({eventId:result.receipt,url,start:slot.start,guests:[{email:mail},{email:'external@example.com'}]},args.deps);
  assert.deepEqual(left,['bot']);assert.equal(calls.length,1);
  const tools=sessions.calendarTools(async()=>'',()=>({google_email:'somebody@example.com'}),{});
  await assert.rejects(tools('calendar_create_event',{}),/calendar_identity/);
});
test('completed working session uses the sponsor attendance service to recover decisions',async()=>{
  const {args}=setup();await sessions.book(args);
  args.deps.history={pages:async(calls,users,signal,n,settings)=>{
    assert.deepEqual(calls,[{id:'bot',task:'11'}]);assert.deepEqual(users,['U3']);assert.equal(settings.prep,true);
    return [{key:'bot',text:'Review the fix.'}];
  }};
  assert.deepEqual(await sessions.discussions(c,args.deps,signal),[]);
  await args.deps.meetings.status('bot','call_ended',now);
  const pages=await sessions.discussions(c,args.deps,signal);
  assert.equal(pages[0].task,'11');
});
