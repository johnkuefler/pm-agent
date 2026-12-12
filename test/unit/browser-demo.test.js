'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {demoData,defaultPlan,validPlan,practice}=require('../../browser-worker/demo-data');
const {site}=require('../../browser-worker/settings');
const {network,samples}=require('../../browser-worker/teamwork');
const {control}=require('../../browser-worker/workspace');
const {rehearse}=require('../../src/runtime/browser-session');
const {design,designTask,illustrateRows,teach}=require('../../src/surfaces/slack/tutorial/browser');
const url=name=>new URL('/projects/api/v3/'+name+'.json',site);
test('an unfamiliar workflow can use vendor help once but can only replay an observed control',async()=>{
  const {walkthrough}=require('../../src/surfaces/slack/tutorial/browser');
  for(const choice of ['Tab: Updates','Destroy']){
    let reads=0;
    const commands=[];
    const rpc=async cmd=>{
      commands.push(cmd.op);
      return {view:'/app/work',options:['Tab: Updates'],frames:['/9j/t'],still:'/9j/a',pointer:{x:123,y:44}};
    };
    const result=await walkthrough({text:'Make a tutorial about Teamwork updates',style:'',workspace:true,
      current:async()=>true,safe:()=>true,bridge:{ready:()=>true,run:fn=>fn(rpc)},
      manual:async()=>{reads++;return [{url:'https://support.teamwork.com/topic',content:'Select Updates.'}];},
      ask:async(_,d)=>d.options?{action:d.previousActionsInOrder.length?'finish':d.vendorHelp?choice:'unsupported'}:
        {approved:true,title:'Updates',step1:{heading:'Check updates',line:'Click Updates.'}}});
    assert.equal(reads,1);
    assert.equal(Boolean(result),choice==='Tab: Updates');
    assert.deepEqual(commands,result?['open','act','open','act']:['open']);
  }
});
test('native sheet, calendar, project, task, daily and weekly values agree across seasons',()=>{
  for(const date of ['2026-12-12','2026-07-16','2026-03-08','2026-11-01']){
    const d=demoData(undefined,Date.parse(date+'T18:00Z'));
    const {timesheets,meta}=d.answer(url('timesheets'));
    const {timelogs}=d.answer(url('time'));
    assert.equal(timelogs.length,22);
    assert.equal(timesheets.length,5);
    assert.equal(meta.total,1515);
    assert.equal(timelogs.reduce((s,t)=>s+t.minutes,0),meta.total);
    assert.equal(d.answer(url('timesheets/totals')).myTimesheetsTotals.total,meta.total);
    assert.deepEqual(d.totals,[360,285,300,300,270]);
    for(const log of timelogs){
      const row=timesheets.find(x=>x.entity.id===log.projectId);
      assert.equal(row.dates[log.timeLogged.slice(0,10)].totalMinutes,log.minutes);
      assert.ok(d.answer(url('tasks')).tasks.some(x=>x.id===log.taskId&&x.projectId===log.projectId));
      assert.equal(log.billable,false);
    }
    assert.equal(new Date(timelogs[0].timeLogged).toLocaleString('en-US',{timeZone:'America/Chicago',hourCycle:'h23',hour:'numeric'}),'08');
  }
});
test('empty, duplicate, unsafe, implausible and unrelated exercises cannot become UI data',()=>{
  for(const value of ['View Hours','Click Submit','https://example.org','<script>','admin','a@b.co','Weekly planning',null]){
    const rows=structuredClone(defaultPlan);rows[0][0]=value;
    assert.throws(()=>demoData(rows));
  }
  for(const value of [-15,11,240,1.2,'60',null]){
    const rows=structuredClone(defaultPlan);rows[1][3]=value;
    assert.equal(validPlan(rows),false);
  }
  assert.equal(validPlan(defaultPlan.map(([p,t])=>[p,t,60,60,60,60,60])),false);
  assert.throws(()=>demoData([]));
});
test('exercise planning varies projects, recovers from unrealistic schedules and keeps the disclosure gate',async()=>{
  const rows=defaultPlan.map(([project,task])=>({project,task,minutes:[45,45,45,45,45]}));
  rows[0].project='Winter campaign';
  const generate=async()=>({overview:true,rows});
  const plan=await design('Check a week',()=>true,null,generate);
  assert.equal(plan.scenario[0][0],'Winter campaign');
  assert.ok(validPlan(plan.scenario));
  assert.equal((await design('Example',()=>false,null,generate)).scenario,undefined);
  assert.equal(await designTask('Example',()=>false,null,async()=>({task:'Example'})),undefined);
});
test('practice tasks cannot change real IDs, base data, recipients, or another recording',async()=>{
  const request={title:'Holiday campaign',list:'First draft',task:'Proofread brochure',taskId:1};
  const first=practice(samples.launch,request);
  const original=JSON.stringify({name:samples.launch.task,taskId:samples.launch.taskId,other:'Keep '+samples.launch.task});
  const changed=first.transform(original);
  assert.equal(changed.name,request.task);
  assert.equal(changed.other,'Keep '+samples.launch.task);
  assert.equal(changed.taskId,samples.launch.taskId);
  assert.equal(first.sample.taskId,samples.launch.taskId);
  assert.notEqual(samples.launch.task,request.task);
  assert.throws(()=>practice(samples.launch,{...request,task:'Delete this'}));
  const d=demoData();d.answer(url('projects')).projects[0].name='Changed';
  assert.notEqual(demoData().answer(url('projects')).projects[0].name,'Changed');
  for(const name of ['time','projects','tasks','timesheets']){
    for(const method of ['POST','DELETE','PUT','PATCH'])assert.equal(network(method,url(name),false,null),'deny');
    assert.equal(d.answer(new URL(url(name).pathname,'https://example.org')),undefined);
  }
  assert.equal(d.answer(url('people')),undefined);
});
test('a new native tab needs matching UI and path evidence within the connected app',()=>{
  const link={tag:'A',id:'work-tab-updates',label:'Updates',href:site+'/app/work/updates'};
  assert.equal(control(link),'Tab: Updates');
  for(const bad of [{label:'Customer name'},{href:site+'/app/work/other'},{id:'untrusted-tab'},{href:link.href+'?account=7'},
    {label:'Billing',id:'work-tab-billing',href:site+'/app/work/billing'}])assert.equal(control({...link,...bad}),undefined);
});
test('a replay with different examples is rejected even if the UI and controls match',async()=>{
  const rpc=async cmd=>({view:'Sheet',options:['Open'],still:'/9j/still',frames:['/9j/f'],pointer:{x:42,y:50},example:{total:cmd.capture?100:80}});
  const run=await rehearse(rpc,'workspace',(_,prev)=>prev.length?'finish':'Open',AbortSignal.timeout(1500));
  await assert.rejects(run.record(),/changed/);
});
test('teach from observed rows only, correct wrong totals and never create extra clicks',()=>{
  const d=demoData(),positions=Object.fromEntries(['Show Brand launch','Show day totals','Show week total'].map(label=>[label,{x:42,y:56}]));
  const clip={positions,label:'Tab: My timesheet',frames:['before','after'],example:{view:'Sheet',rows:d.plan,total:d.total,daily:d.totals}};
  const clips=illustrateRows([clip]);
  assert.equal(clips.length,4);
  assert.equal(clips.filter(c=>c.pointer?.pointOnly).length,3);
  assert.match(teach(clips[1],'Empty'),/Monday shows one hour.*Wednesday is blank/);
  assert.match(teach(clips[2],'Five hours'),/six hours/);
  assert.match(teach(clips[3],'Twenty hours'),/twenty-five hours and fifteen minutes/);
  assert.equal(illustrateRows([{...clip,positions:{}}]).length,1);
});
