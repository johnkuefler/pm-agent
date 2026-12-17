'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHmac } = require('node:crypto');
const { verifySlackRequest } = require('../../src/runtime/source-attestation');
const { projectRollover } = require('../../src/surfaces/slack/project-rollover');
const { preview, apply } = require('../../src/integrations/teamwork-rollover');
const outcome = require('../../src/surfaces/slack/job-outcome');
const { privateDelivery } = require('../../src/surfaces/slack/private-delivery');
const { readServerSource } = require('../helpers/server-source');

const move = { project_id: 2, source_project_id: 1, destination_tasklist_id: 12,
  move_task_ids: Array.from({length:13}, (_,i) => 100+i) };
const cleanup = { project_id: 2, duplicate_tasklist_id: 11, delete_duplicate_ids: Array.from({length:22}, (_,i) => 22+i) };
const budget = { project_id: 2, monthly_usd: 6000, start_date: '2027-01-01' };
const table = { project_id: 2, source_project_id: 1, copy_shared_columns: true };
const all = { ...move, ...cleanup, ...budget, ...table };
const command = text => text.match(/Confirm rollover [0-9a-f]{12}/)?.[0];
const page = count => ({ page: { count, hasMore: false } });
const base = '/projects/api/v3';
const clone = structuredClone;
function fixture() {
  const tasks = new Map(), records = new Map(), series = {};
  function row(id, name, list, projectId) {
    return { id, name, tasklist: { id: list, meta: { projectId } }, status: 'new',
      sequenceId: null, isPrivate: 0, parentTaskId: 0, progress: 0, updatedAt: 'v1',
      userPermissions: { canEdit: true }, attachments: [] };
  }
  for (let i=0; i<24; i++) {
    const m = Math.floor(i/2)+1;
    const t = row(20+i, i%2 ? 'PM' : 'AM', 11, 2);
    t.assignees = [{ type: 'users', id: i%2+4 }];
    t.estimateMinutes = i%2 ? 225 : 120;
    t.startDate = '2027-' + String(m).padStart(2,'0') + '-01';
    t.dueDate = new Date(Date.UTC(2027,m,0)).toISOString().slice(0,10);
    if (m===1) {
      t.sequenceId = t.id+1000;
      series[t.sequenceId] = { id:t.sequenceId, frequency:'monthly', monthlyRepeatType:'lastDayOfMonth',
        endDate:'2027-12-31T00:00:00Z' };
    }
    tasks.set(t.id,t);
  }
  tasks.set(19,row(19,'Meetings',11,2));
  for (let i=100;i<117;i++) tasks.set(i,row(i,'Work '+i,10,1));
  const f = { tasks, series, records, writes: [], jobs: [], approved:true, admin:true, manage:true, person:7, time:1,
    budgets: [], views: {1:[{ projectId:'1', userId:'', dataType:'teamwork/tasks', isTemporary:true,
      isProjectSpecific:true, filters:'private', displaySettings:{ columns:{ name:{enabled:true,position:'0'},
        repeats:{enabled:true,position:'1'}, 'cf-9':{enabled:false,position:'2'} } } }], 2:[]} };
  async function get(path) {
    if (f.throttled) {
      f.throttled = false;
      throw {response:{status:429,headers:{'retry-after':'3'}}};
    }
    const url = new URL(path,'https://test.invalid');
    const p = url.pathname.replace(base,'');
    if (p==='/account.json') return { account:{ isMultiCurrencyInUse: !!f.multi, currency:{code:'USD',decimalPoints:'2'} } };
    if (p.includes('/people/')) return { person:{id:f.person,isAdmin:false}, included:{projectPermissions:{
      [f.person]: {active:true,inOwnerCompany:true,canAccess:true,isArchived:false,projectAdministrator:f.admin,
        canManageProjectBudget:f.manage, canViewProjectBudget:true} }} };
    if (p==='/projects/budgets.json') return { budgets:clone(f.budgets), meta:page(f.budgets.length) };
    if (p.startsWith('/projects/')) return { project:{id:Number(p.split('/')[2].split('.')[0]),name:p.endsWith('/1.json')?'Retainer 2026':'Retainer 2027',status:'active',
      activePages:{ finance:true, table:true }, budgetCount:0} };
    if (p==='/me/dataviews.json') {
      assert.equal(url.searchParams.get('userId'),'0');
      return {dataViews:clone(f.views[url.searchParams.get('projectId')])};
    }
    if (p==='/customfields.json') return {customfields:[]};
    if (p==='/tasklists/11/tasks.json') {
      const rows = [...tasks.values()].filter(t => t.tasklist.id===11 && !t.deletedAt);
      return { tasks:clone(rows), meta:page(rows.length+Number(!!f.partial)), included:{taskSequences:clone(series)} };
    }
    if (p.startsWith('/tasklists/')) {
      const id=Number(p.split('/')[2].split('.')[0]);
      return {tasklist:{id,projectId:f.wrongList||id===10?1:2,status:'new',
        name:id===10?(f.sourceList||'Backlog - 10'):id===12?'Backlog':'Admin'}};
    }
    const id = Number(p.match(/^\/tasks\/(\d+)/)?.[1]);
    for (const [endpoint,field] of [['subtasks','tasks'],['comments','comments'],['time','timelogs']]) {
      if (p.endsWith('/'+endpoint+'.json')) {
        const rows = f.history===endpoint ? [{}] : [];
        return { [field]:rows,meta:page(rows.length) };
      }
    }
    assert.ok(tasks.has(id),path);
    if (tasks.get(id).deletedAt && f.missing) throw {response:{status:f.missing}};
    return { task:clone(tasks.get(id)), included:{ taskSequences:clone(series) } };
  }
  async function send(method,path,body) {
    f.writes.push({method,path,body});
    if (method==='PUT') {
      const t=tasks.get(body.taskId);
      assert.equal(path,'/tasks/'+t.id+'/move.json');
      t.tasklist={id:body.tasklistId,meta:{projectId:body.projectId}};
      if(f.drift) t.parentTaskId=55;
    } else if(method==='DELETE') {
      const id=Number(path.match(/tasks\/(\d+)/)[1]);
      if (!f.ignoreDelete) tasks.get(id).deletedAt='now';
    } else if(method==='POST' && path===base+'/projects/budgets.json') {
      const b={...body.budget,id:87,startDate:'2027-01-01',endDate:'2027-01-31',status:'UPCOMING'};
      if(f.budgetDrift)b.repeatPeriod=2;
      f.budgets.push(b);
      return {budget:b};
    } else if (method==='POST' && path==='/me/dataviews.json') {
      if(!f.ignoreView) f.views[2]=[clone(body.dataview)];
    } else throw Error('unexpected write');
    if(f.timeout)throw Error('lost response');
  }
  const store = { read:async key=>clone(records.get(key)),update:async (key,fn) => {
    const value = fn(clone(records.get(key)));
    if(value) {value.version=(records.get(key)?.version||0)+1; records.set(key,clone(value));}
    return {changed:!!value,value};
  }};
  const {bind} = privateDelivery({audience:async o=>[o.user],revision:()=>1,bot:()=>'UBOT'});
  const api = projectRollover({ store, get, send, approved:()=>f.approved, now:()=>f.time, bind,
    interpret:async args=>f.classify ? f.classify(args) : {intent:'other'},
    sleep:async ms=>{f.time+=ms;},
    access:{ verifiedStaff:async()=>[{person:{id:f.person}}] },
    queue:async ({origin,args,connectionId,toolName})=>f.jobs.push({origin,args,connection_id:connectionId,tool_name:toolName}) });
  let seq=100;
  async function dm(text,override={},tamper=false) {
    const event={channel_type:'im',type:'message',channel:'D1',user:'U1',ts:'1783960200.'+seq++,text,...override};
    const body={type:'event_callback',event_id:'E'+seq,team_id:'T1',event_time:1783960200,event};
    const rawBody=Buffer.from(JSON.stringify(body)),timestamp='1783960200',signingSecret='fixture';
    const signature='v0='+createHmac('sha256',signingSecret).update('v0:'+timestamp+':').update(rawBody).digest('hex');
    const {attestation:source}=verifySlackRequest({body,rawBody,timestamp,signature,signingSecret,now:new Date(Number(timestamp)*1000)});
    const reply=await api.inbound(tamper?{...event,text:'tampered'}:event,source);
    const defs=[], exec={};
    api.attach(defs,exec,source);
    return {reply,defs,async review(input) {
      await exec.teamwork_preview_project_rollover(input);
      return api.review(source);
    }};
  }
  return Object.assign(f,{dm,api,get,send,review:async a=>(await dm('Roll this project forward')).review(a),
    plan:a=>preview(get,a,f.person,f.approved),apply:p=>apply(get,send,p,f.person,f.approved)});
}

test('signed review, private confirmation, single durable job and verified four-part receipt',async()=>{
  const f=fixture();
  const review=await f.review(all);
  assert.match(review,/13 tasks/);
  assert.match(review,/22 duplicate/);
  assert.match(review,/6000\.00 USD/);
  assert.match(review,/name, repeats/);
  const c=command(review);
  assert.ok(c);
  for(const o of [{user:'U2'},{channel:'D2'},{thread_ts:'1.2'},{channel_type:'mpim'},{bot_id:'B1'},{subtype:'message_changed'}])
    await f.dm(c,o);
  await f.dm(c,{},true);
  await f.dm('yes');
  await f.dm('message '+c);
  assert.equal(f.jobs.length,0);
  await Promise.all([f.dm(c),f.dm(c)]);
  assert.equal(f.jobs.length,1);
  const job=f.jobs[0];
  f.throttled=true;
  assert.ok(outcome.isRollover(job));
  assert.equal(f.writes.length,0);
  const r=await f.api.execute(job);
  assert.equal(r.verified,true,r.message);
  assert.ok(f.time>120000 && f.time<420000, 'pace requests within the worker deadline');
  assert.deepEqual(r.moved,move.move_task_ids);
  assert.deepEqual(r.deleted,cleanup.delete_duplicate_ids);
  assert.deepEqual([19,20,21].map(id=>f.tasks.get(id).deletedAt),[undefined,undefined,undefined]);
  assert.equal([...f.tasks.values()].filter(t=>t.tasklist.id===10).length,4);
  for(const id of r.moved)assert.equal(f.tasks.get(id).parentTaskId,0);
  assert.equal(f.writes.length,37);
  assert.deepEqual(f.writes[35].body.budget,{projectId:2,financialCapacity:600000,type:'FINANCIAL',budgetCategory:'STANDARD',
    isRepeating:true,repeatUnit:'MONTH',repeatPeriod:1,timelogType:'BILLABLE',startDateTime:'2027-01-01',isPrepaid:false,isRetainer:false});
  const v=f.views[2][0];
  assert.equal(v.projectId,2);
  assert.equal(v.userId,0);
  assert.equal(v.filters,undefined);
  assert.deepEqual(v.displaySettings.columns.repeats,{position:1,enabled:true});
  assert.equal(outcome.failed(job,r),false);
  assert.match(outcome.render({...job,status:'done',result:r}).text,/Verified deletions 22 of 22/);
  assert.equal((await f.api.execute(job)).verified,false);
  assert.equal(f.writes.length,37);
});

test('expired, cancelled, superseded and unauthorized confirmations fail closed',async()=>{
  const f=fixture();
  for(const o of [{channel_type:'channel'},{channel:'C1'},{app_id:'A'},{files:[{id:'F'}]}])
    assert.equal((await f.dm('preview',o)).defs.length,0);
  const old=command(await f.review(move));
  const cancel=command(await f.review(table));
  await f.dm(old);
  await f.dm(cancel.replace('Confirm','Cancel'));
  await f.dm(cancel);
  const expired=command(await f.review(cleanup));
  f.time+=900001;
  await f.dm(expired);
  assert.equal(f.jobs.length,0);
  const c=command(await f.review(all));
  await f.dm(c);
  f.admin=false;
  const r=await f.api.execute(f.jobs[0]);
  assert.equal(r.verified,false);
  assert.equal(f.writes.length,0);
  assert.match(outcome.render({...f.jobs[0],status:'failed',result:r}).text,/Stopped/);
});

test('financial approval, budget permission and single-currency checks at review and execution',async()=>{
  for(const mutate of [f=>f.approved=false,f=>f.manage=false,f=>f.multi=true,f=>f.budgets.push({projectId:2})]) {
    const f=fixture(), p=await f.plan(budget);
    mutate(f);
    assert.equal((await f.apply(p)).verified,false);
    assert.equal(command(await f.review(budget)),undefined);
    assert.equal(f.writes.length,0);
  }
  const f=fixture();
  f.approved=false;
  assert.equal((await f.dm('review')).defs[0].input_schema.properties.monthly_usd,undefined);
  assert.ok(command(await f.review(move)));
});

test('rejects malformed IDs, overlapping scopes, invalid amounts and unscheduled budget dates',async()=>{
  const f=fixture();
  for (const input of [{}, {...move,move_task_ids:[100,100]}, {...move,move_task_ids:['100']},
    {...move,source_project_id:2},{...move,move_task_ids:[]},{...all,move_task_ids:[22]},
    {...budget,monthly_usd:0},{...budget,monthly_usd:1.001},{...budget,start_date:'2027-01-15'},
    {...budget,end_date:'2027-12-31'},{...table,copy_shared_columns:false},{...cleanup,delete_duplicate_ids:[20]}])
    await assert.rejects(f.plan(input));
  assert.equal(f.writes.length,0);
});

test('selection and recurring coverage are revalidated before any changes',async()=>{
  for(const mutate of [f=>f.person++,f=>f.wrongList=true,f=>f.partial=true,
    f=>f.tasks.get(100).updatedAt='v2', f=>f.tasks.get(100).sequenceId=44, f=>f.tasks.get(100).status='completed',
    f=>f.tasks.get(22).assignees=[],f=>f.tasks.get(22).estimateMinutes++,f=>f.tasks.get(22).sequenceId=1020,
    f=>f.tasks.get(22).attachments=[{id:1}],f=>f.tasks.get(23).parentTaskId=22,
    f=>f.series[1020].endDate='2027-03-31',f=>f.tasks.get(20).status='completed',
    f=>f.views[1][0].displaySettings.columns.repeats.enabled=false]) {
    const f=fixture(), p=await f.plan(all);
    mutate(f);
    assert.equal((await f.apply(p)).verified,false);
    assert.equal(f.writes.length,0);
  }
});

test('existing children, time or comments protect even a matching duplicate',async()=>{
  for(const history of ['comments','time','subtasks']) {
    const f=fixture(), p=await f.plan(cleanup);
    f.history=history;
    const r=await f.apply(p);
    assert.equal(r.verified,false);
    assert.match(r.message,/history/);
    assert.equal(f.writes.length,0);
  }
});

test('uncertain outcomes stop immediately and report only confirmed counts',async()=>{
  for(const [input,key] of [[all,'drift'],[all,'timeout'],[cleanup,'ignoreDelete'],[budget,'budgetDrift'],[table,'ignoreView']]) {
    const f=fixture(), p=await f.plan(input);
    f[key]=true;
    const r=await f.apply(p);
    assert.equal(r.verified,false);
    assert.equal(r.moved.length+r.deleted.length,0);
    assert.equal(f.writes.length,1);
    assert.match(r.message,/Stopped/);
  }
  for (const status of [404,403]) {
    const f=fixture();
    f.missing=status;
    assert.equal((await f.apply(await f.plan(cleanup))).verified,status===404);
  }
});

test('personal, missing and incompatible views cannot replace a shared layout',async()=>{
  for (const mutate of [f=>f.views[1]=[],f=>f.views[1][0].userId='7',f=>f.views[1][0].projectId='8',
    f=>f.views[1][0].displaySettings.columns['cf-9'].enabled=true]) {
    const f=fixture();
    mutate(f);
    await assert.rejects(f.plan(table));
    assert.equal(f.writes.length,0);
  }
  const f=fixture();
  f.views[2]=[{...clone(f.views[1][0]),projectId:'2'}];
  assert.match(await f.review(table),/already matches/);
  assert.equal(f.writes.length,0);
});

test('a budget correction replaces only that field and the obsolete code never queues work',async()=>{
  const f=fixture(), old=command(await f.review(all));
  f.classify=()=>({intent:'revise',monthly:4500,omit:[]});
  const next=(await f.dm('Make that $4,500 a month, exclude support')).reply;
  assert.match(next,/4500\.00 USD/);
  assert.match(next,/Move 13 tasks/);
  assert.match(next,/Delete 22 duplicate/);
  assert.match(next,/Copy the shared Table/);
  assert.notEqual(command(next),old);
  await f.dm(old);
  await f.dm(command(next),{user:'U2'});
  assert.equal(f.jobs.length,0);
  assert.equal(f.writes.length,0);
  await f.dm(command(next));
  assert.equal(f.jobs.length,1);
  assert.equal((await f.api.execute(f.jobs[0])).verified,true);
  assert.equal(f.writes[35].body.budget.financialCapacity,450000);
});

test('draft survives approval expiry but requires fresh approval after live validation',async()=>{
  const f=fixture(), old=command(await f.review(all));
  f.time+=86400000;
  await f.dm(old);
  assert.equal(f.jobs.length,0);
  f.classify=()=>({intent:'refresh'});
  const refreshed=(await f.dm('Where did we leave this?')).reply;
  assert.ok(command(refreshed));
  f.manage=false;
  assert.match((await f.dm('Can you refresh the review?')).reply,/rights/);
  await f.dm(command(refreshed));
  assert.equal(f.jobs.length,0);
  assert.equal(f.writes.length,0);
});

test('ambiguous or invented totals revoke the earlier review, never silently restore it',async()=>{
  for(const change of [{intent:'clarify'},{intent:'revise',monthly:999,omit:[]}]){
    const f=fixture(),old=command(await f.review(all));
    f.classify=()=>change;
    assert.match((await f.dm('That total is wrong')).reply,/monthly dollar amount/);
    f.classify=()=>({intent:'refresh'});
    assert.equal(command((await f.dm('show me again')).reply),undefined);
    await f.dm(old);
    assert.equal(f.jobs.length,0);
    f.classify=()=>({intent:'revise',monthly:4500,omit:['columns']});
    const result=(await f.dm('4500 a month and skip the layout')).reply;
    assert.match(result,/4500\.00/);
    assert.doesNotMatch(result,/Copy the shared Table/);
  }
});

const request='remove the duplicate am and pm tasks. make the january one set to recur monthly. then move the 2026 backlog tasks to the 2027 backlog.';
const taskChange={intent:'tasks',operations:['cleanup','monthly','moves'],labels:['AM','PM'],list:'backlog',monthly:null,omit:[],keepOthers:false};

test('a concrete answer to a clarification previews only the named work, then verifies it in one job',async()=>{
  const f=fixture();
  for (let id=20;id<44;id++) f.tasks.get(id).name='Web Retainer - '+f.tasks.get(id).name;
  const old=command(await f.review(all));
  f.classify=()=>({intent:'clarify'});
  await f.dm('Change the rollover');
  f.classify=args=>{
    assert.equal(args.needsClarification,true);
    assert.equal(args.text,request);
    return taskChange;
  };
  const reply=(await f.dm(request)).reply;
  assert.match(reply,/January AM and PM tasks already repeat monthly/);
  assert.match(reply,/13 selected tasks.*2026.*Backlog/);
  assert.match(reply,/Delete 22 duplicate/);
  assert.doesNotMatch(reply,/invalidated|budget|Table|what exactly/i);
  assert.ok(command(reply));
  assert.doesNotMatch(reply,/100, 101/);
  const details=(await f.dm('show task IDs')).reply;
  assert.match(details,/Move 100, 101/);
  assert.match(details,/Keep 20, 21/);
  assert.match(details,/Delete 22, 23/);
  assert.equal(command(details),undefined);
  await f.dm(old);
  assert.equal(f.jobs.length,0);
  assert.equal(f.writes.length,0);
  await f.dm(command(reply));
  assert.equal(f.jobs.length,1);
  const result=await f.api.execute(f.jobs[0]);
  assert.equal(result.verified,true,result.message);
  assert.deepEqual(result.deleted,cleanup.delete_duplicate_ids);
  assert.deepEqual(result.moved,move.move_task_ids);
  assert.equal(f.writes.length,35);
  assert.ok(f.writes.every(w=>w.method==='DELETE'||w.method==='PUT'));
});

test('a single named group stays narrowed after refresh and unrelated DM turns pass through',async()=>{
  const f=fixture();
  await f.review(all);
  f.classify=()=>({...taskChange,operations:['cleanup'],labels:['AM'],list:null});
  const reply=(await f.dm('Only delete the duplicate AM tasks.')).reply;
  assert.match(reply,/Delete 11 duplicate/);
  f.classify=()=>({intent:'other'});
  assert.equal((await f.dm('What meetings are on my calendar?')).reply,undefined);
  f.classify=()=>({intent:'refresh'});
  const next=(await f.dm('show it again')).reply;
  await f.dm(command(next));
  const result=await f.api.execute(f.jobs[0]);
  assert.deepEqual(result.deleted,cleanup.delete_duplicate_ids.filter(id=>id%2===0));
  assert.deepEqual(result.moved,[]);
});

test('a schedule request alone verifies the series without offering deletion or another approval',async()=>{
  const f=fixture(), old=command(await f.review(all));
  f.classify=()=>({...taskChange,operations:['monthly'],list:null});
  const reply=(await f.dm('Make the January AM and PM tasks repeat monthly')).reply;
  assert.match(reply,/already repeat monthly/);
  assert.doesNotMatch(reply,/delete|confirm|budget|move/i);
  f.classify=()=>({intent:'refresh'});
  assert.equal(command((await f.dm('refresh')).reply),undefined);
  await f.dm(old);
  assert.equal(f.jobs.length+f.writes.length,0);
});

test('a later move edit keeps verification separate from duplicate removal',async()=>{
  const f=fixture();
  await f.review(all);
  f.classify=()=>({...taskChange,operations:['monthly','moves']});
  const first=(await f.dm('Make January AM and PM recur monthly and move the backlog')).reply;
  assert.ok(command(first));
  assert.doesNotMatch(first,/Delete/);
  f.classify=()=>({...taskChange,operations:['moves'],labels:[],keepOthers:true});
  const next=(await f.dm('Move the 2026 backlog to the 2027 backlog and keep the rest')).reply;
  assert.doesNotMatch(next,/Delete/);
  await f.dm(command(next));
  const result=await f.api.execute(f.jobs[0]);
  assert.deepEqual(result.moved,move.move_task_ids);
  assert.deepEqual(result.deleted,[]);
});

test('task selection cannot invent work, reverse years or ignore a missing series or list mismatch',async()=>{
  for(const [text,change,mutate] of [
    [request.replace('2027','2025'),taskChange],
    [request.replace('january','february'),taskChange],
    [request,{...taskChange,labels:['Payroll']}],
    [request,{...taskChange,monthly:2027}],
    [request,taskChange,f=>f.sourceList='Design'],
    [request,taskChange,f=>f.sourceList='Backlog - 2025'],
    [request,taskChange,f=>f.series[1020].frequency='weekly'],
    [request,taskChange,f=>f.tasks.get(24).name='Other - AM'],
  ]){
    const f=fixture(),old=command(await f.review(all));
    mutate?.(f);
    f.classify=()=>change;
    const result=(await f.dm(text)).reply;
    assert.ok(result);
    assert.equal(command(result),undefined);
    await f.dm(old);
    assert.equal(f.jobs.length+f.writes.length,0);
  }
});

test('a missing model list label is recovered from the request and checked again before writes',async()=>{
  const f=fixture();
  await f.review(all);
  f.classify=()=>({...taskChange,operations:['moves'],labels:[],list:null,omit:['duplicates']});
  const reply=(await f.dm('Leave the duplicates alone and just move the backlog')).reply;
  assert.doesNotMatch(reply,/delete|budget|Table/i);
  await f.dm(command(reply));
  f.sourceList='Admin';
  const result=await f.api.execute(f.jobs[0]);
  assert.equal(result.verified,false);
  assert.equal(f.writes.length,0);
});

test('revision cannot cross DM, approval, expiration or concurrent confirmation boundaries',async()=>{
  const f=fixture(),old=command(await f.review(all));
  let count=0;
  f.classify=async()=>{count++;await f.dm(old);return {intent:'refresh'};};
  for(const other of [{user:'U2'},{channel:'D2'},{thread_ts:'1.2'}])
    assert.equal((await f.dm('refresh',other)).reply,undefined);
  f.approved=false;
  assert.equal((await f.dm('refresh')).reply,undefined);
  f.approved=true;
  assert.equal(count,0);
  assert.match((await f.dm('refresh')).reply,/newer review/);
  assert.equal(f.jobs.length,1);
  assert.equal(f.writes.length,0);
  const g=fixture();await g.review(all);g.time+=8*86400000;
  g.classify=f.classify;
  assert.equal((await g.dm('refresh')).reply,undefined);
  assert.equal(count,1);
});

test('Teamwork custom-field aliases coalesce, conflicting settings and position collisions fail closed',async()=>{
  const f=fixture();
  const c=f.views[1][0].displaySettings.columns;
  c.cf9={...c['cf-9']};
  const plan=await f.plan(table);
  assert.ok(plan.columns['cf-9']);
  assert.equal(plan.columns.cf9,undefined);
  c.cf9.enabled=true;
  await assert.rejects(f.plan(table),/conflicting/);
  delete c.cf9;
  c.cf10={...c['cf-9']};
  await assert.rejects(f.plan(table),/ambiguous/);
  assert.equal(f.writes.length,0);
});

test('Slack exposes only the review tool and executes confirmed jobs through the worker',()=>{
  const src=readServerSource();
  assert.match(src,/if \(isDirect\) rollover\.attach/);
  assert.match(src,/await rollover\.inbound\(event,sourceAttestation\)/);
  assert.match(src,/jobOutcome\.isRollover\(job\) \? await rollover\.execute/);
  assert.doesNotMatch(src,/You CANNOT delete Teamwork records/);
});
