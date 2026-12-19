'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const {verifySlackRequest}=require('../../src/runtime/source-attestation');
const {projectManagement,key,quality,configuration}=require('../../src/runtime/pm/manager');
const {plan,inventory}=require('../../src/runtime/pm/planning');
const {execute,bind,hours,allowedNow}=require('../../src/runtime/pm/effects');
const {sources}=require('../../src/runtime/pm/context');
const tw=require('../../src/runtime/pm/teamwork');
process.env.TEAMWORK_BASE_URL='https://agency.teamwork.com';
const financial=x=>/\$|secret money/i.test(x);
const at=Date.parse('2026-12-15T16:15:00Z');
const cfg={project:'1',nora:'2',person:'3',sponsor:'U3',team:'T1',mode:'acting',allow:['nudge','status','create','annotate','escalate'],
  lists:['4'],privateLists:['5'],channel:'C1',channelName:'project',broadcast:true,charter:'Organize delivery',maxWrites:2,maxMinutes:60};
const item={id:'6',title:'Review',due:'2026-12-14',start:'2026-12-14',list:'4',owners:['3'],minutes:60,predecessors:[],done:false,stages:[{key:'1/2',name:'Ready'}]};
const base={project:{id:'1',name:'Demo'},today:'2026-12-15',people:[{id:'3',name:'Alex',staff:true},{id:'2',name:'Nora',staff:true}],
  tasks:[item],lists:[{id:'4'}],comments:[],milestones:[]};
const secret={lists:[{id:'5'}],tasks:[{...item,id:'7',title:'Confidential',list:'5'}],comments:[],milestones:[]};
const proposal={kind:'nudge',task:'6',source:'tasks/6',reason:'Review overdue',text:'Is the review blocked?'};
const output={health:'at_risk',summary:'Review remains open.',priorities:['Check the review.'],records:[],proposals:[proposal]};
const permission={'edit-all-tasks':1,'add-tasks':1};
function signed(text,user='U3',fields={}) {
  const event={type:'message',channel:'D1',channel_type:'im',user,ts:'1.2',text,...fields};
  const body={event,team_id:'T1',event_id:'Ev'},rawBody=Buffer.from(JSON.stringify(body));
  const timestamp=String(Math.floor(Date.now()/1000));
  const signature='v0='+crypto.createHmac('sha256','test').update('v0:'+timestamp+':').update(rawBody).digest('hex');
  return [event,verifySlackRequest({body,rawBody,timestamp,signature,signingSecret:'test'}).attestation];
}
function harness(){
  const map=new Map(),copy=structuredClone;
  const store={async scan(kind){return Array.from(map,([key,value])=>({key,value:copy(value)})).filter(r=>r.key.startsWith('collab:'+kind+':'));},
    async read(k){return copy(map.get(k));},async update(k,fn){
      const row=map.get(k),v=fn(copy(row));
      if(v){v.version=(row?.version||0)+1;map.set(k,copy(v));}
      return {changed:!!v,value:copy(v||row)};
    }};
  const env={now:at,owner:'2',messages:[],reads:0,inputs:[],base:copy(base),restricted:copy(secret),
    actions:[copy(proposal)],row:()=>map.get(key('1')),store};
  env.questions=[];
  const deps={store,financial,respond:async(_,input)=>{env.questions.push(input);return env.response||answer;},now:()=>env.now,client:{get:async()=>{}},botId:()=>'B',
    access:{verifiedStaff:async()=>[{person:{id:env.staff||3}}]},db:{getState:async()=>({workspace:'T1',ids:{U3:{person:3}}})},
    snapshot:async({preview})=>{
      env.reads++;
      tw.check(preview||env.owner==='2','transferred');
      if(env.fail)tw.check(false,env.fail);
      if(env.changeOn===env.reads)env.base.tasks[0].title='Revised';
      return {base:copy(env.base),restricted:copy(env.restricted),permissions:permission,owner:env.owner,
        fingerprint:tw.hash([env.base,env.restricted]),raw:new Map()};
    },sources:async()=>({rows:env.sources||[],gaps:[]}),
    infer:async(prompt,input)=>{
      env.inputs.push(input);
      if(input.latestComments)return {workStages:['1/2'],order:['7','6'],qa:[]};
      if(input.candidates)return {allow:env.veto?[]:[0,1,2],quantities:{0:[],1:[],2:[]}};
      if(input.privateContext)return {...output,summary:'Confidential',proposals:env.privateActions||[]};
      return {...output,proposals:env.actions};
    },slack:async(method,body)=>{
      if(method==='users.info')return {user:{id:'U3',tz:'America/Chicago'}};
      if(method==='auth.test')return {team_id:'T1',user_id:'B'};
      if(method==='conversations.info')return {channel:{id:'C1',name:'project',is_member:true,is_shared:!!env.external,is_private:false}};
      if(method==='conversations.open')return {channel:{id:'D1'}};
      if(method==='chat.postMessage'){
        env.messages.push(body);if(env.lost)throw Error('provider lost reply');
        return {ok:true,channel:body.channel,ts:'1.4'};
      }
      throw Error(method);
    }};
  const pm=projectManagement(deps);
  return Object.assign(env,{deps,pm,init:(extra={})=>pm.configure({...cfg,...extra}),tick:()=>pm.tick(),dm:(...args)=>pm.inbound(...signed(...args))});
}
test('delivery preview is read-only and concurrent review reserves one verified assignment',async()=>{
  for(const conflict of [false,true]){
    const h=harness();h.actions=[];
    h.base.project.end='2026-12-30';
    for(const t of [...h.base.tasks,...h.restricted.tasks])t.description='';
    Object.assign(h.restricted.tasks[0],{owners:[],due:null});
    let writes=0,version='a';
    h.deps.capacity=async()=>({calendar:[{day:'2026-12-17',minutes:120}],revision:version});
    h.deps.execute=async({a,before})=>{
      assert.equal(a.kind,'allocate');assert.equal(a.task,'7');assert.equal(a.person,'3');
      if(conflict)version='b';
      await before();writes++;return {status:'verified',receipt:a.task};
    };
    const delivery={worker:'3',workLists:['4'],qaLists:['5']};
    const preview=await h.pm.control({action:'preview',config:{...cfg,delivery}});
    assert.deepEqual(preview.kinds,['allocate']);assert.equal(h.row(),undefined);
    await h.init({delivery});
    await Promise.all([h.tick(),h.tick()]);
    assert.equal(h.row().issue,conflict?'capacity_changed':null);
    assert.equal(writes,conflict?0:1);
    assert.equal(h.row().receipts.length,writes);
    if(writes)assert.equal(h.row().receipts[0].due,'2026-12-17');
    assert.equal(h.messages.length,0);
  }
});
test('the private signoff handoff is sent once even across repeated final reviews',async()=>{
  const h=harness();h.actions=[];h.base.project.end='2026-12-30';
  for(const t of [...h.base.tasks,...h.restricted.tasks])Object.assign(t,{description:'',done:true,completed:'2026-12-15'});
  h.deps.capacity=async()=>({calendar:[],revision:'done'});
  await h.init({delivery:{worker:'3',workLists:['4'],qaLists:['5']}});
  await h.tick();
  assert.equal(h.row().issue,null);
  assert.equal(h.row().receipts[0].milestone,'signoff');
  h.now+=86400001;await h.tick();
  assert.equal(h.messages.length,1);assert.equal(h.messages[0].channel,'D1');
  assert.match(h.messages[0].text,/signoff/);
});
test('a review handoff suppresses an independent planner nudge and blocks stale writes',async()=>{
  for(const change of [false,true]){
    const h=harness();
    h.base.project.end='2026-12-30';
    const review=[{key:'1/4',name:'External signoff'}];
    for(const t of [...h.base.tasks,...h.restricted.tasks])Object.assign(t,{description:'',stages:review});
    if(change)Object.assign(h.restricted.tasks[0],{stages:item.stages,owners:[],due:null});
    h.deps.capacity=async()=>({calendar:[{day:'2026-12-17',minutes:120}],revision:'v'});
    let tried=false;
    h.deps.execute=async({a,before})=>{
      tried=true;assert.equal(a.task,'7');
      h.restricted.tasks[0].stages=review;
      await before();assert.fail('handoff must stop the write');
    };
    await h.init({delivery:{worker:'3',workLists:['4'],qaLists:['5']}});
    await h.tick();
    assert.equal(tried,change);
    assert.equal(h.row().issue,change?'changed':null);
    assert.equal(h.row().receipts.length,0);
    assert(!h.row().actions.some(a=>a.kind==='nudge'));
  }
});
test('configuration is explicit, narrow and cannot alias a human',()=>{
  for(const extra of [{nora:'3'},{allow:['email']},{privateLists:['4']},{maxWrites:99},{mode:'all'},{charter:'$20'},{channel:'X'}])
    assert.throws(()=>configuration({...cfg,...extra},financial));
  assert.throws(()=>tw.api('abc','http://x.teamwork.com'));
  assert.throws(()=>tw.api('abc','https://teamwork.com.attacker.tld'));
});
test('credential is never forwarded off tenant or taken from general tools',async()=>{
  const old=process.env.TEAMWORK_API_KEY;
  try{
    process.env.TEAMWORK_API_KEY='human';
    assert.throws(()=>tw.api('human'));
    const client=tw.api('robot',process.env.TEAMWORK_BASE_URL,async options=>{
      assert.equal(options.maxRedirects,0);assert.equal(options.auth.username,'robot');return {data:{person:{id:3}}};
    });
    await assert.rejects(client.get('//x.invalid'),/tenant/);
    await assert.rejects(tw.identify(client.get,'2'),/identity_mismatch/);
  }finally{if(old==null)delete process.env.TEAMWORK_API_KEY;else process.env.TEAMWORK_API_KEY=old;}
});
test('shadow review never acts or shares private evidence with shared prompts, UI or reports',async()=>{
  const h=harness();h.owner='3';await h.init({mode:'shadow'});await h.tick();
  assert.equal(h.row().private.summary,'Confidential');
  assert.equal(h.row().actions[0].authority,'shadow');
  assert.equal(h.messages.length,0);
  const visible=[await h.pm.view(),quality(await h.store.scan('pmproject'),at),
    ...h.inputs.filter(i=>i.tasks?.some(t=>t.id==='6'))];
  assert.doesNotMatch(JSON.stringify(visible),/Confidential/);
  assert.equal(h.row().shared.counts.open,1);
  assert.equal(await h.pm.insight('1','T1','U2'),null);
});
test('acting waits for assignment, single lease across concurrent ticks, then stops on transfer',async()=>{
  const h=harness();h.owner='3';await h.init();await h.tick();assert.equal(h.row().issue,'awaiting_owner');
  h.owner='2';h.now+=61000;await Promise.all([h.tick(),h.tick(),h.tick()]);
  assert.equal(h.messages.length,1);assert.equal(h.row().receipts[0].status,'verified');
  h.now+=61000;await h.tick();assert.equal(h.messages.length,1);
  h.owner='3';h.now+=1000000;await h.tick();
  assert.equal(h.row().paused,true);assert.equal(h.row().shared,null);
});
test('only the exact verified direct sponsor can approve an assisted action once',async()=>{
  const h=harness();await h.init({mode:'assisted'});await h.tick();
  assert.equal(h.messages.length,0);
  const a=h.row().actions[0],text='PM approve '+a.key;
  assert.equal(await h.dm('yes'),null);
  assert.equal(await h.dm(text,'U3',{thread_ts:'1.1'}),null);
  assert.match(await h.dm(text,'U4'),/No change/);
  const [e,s]=signed('PM reject '+a.key);assert.equal(await h.pm.inbound({...e,text},s),null);
  assert.match(await h.dm(text),/^Approved/);
  assert.match(await h.dm(text),/No change/);
  await h.tick();assert.equal(h.messages.length,1);
  assert.match(await h.dm('PM helpful '+a.key),/Recorded/);
  assert.match(await h.dm('PM helpful '+a.key),/No change/);
  assert.equal(quality(await h.store.scan('pmproject'),at).helpful,1);
});
test('QA status is available only in the exact sponsor DM and vanishes on revocation',async()=>{
  const h=harness();await h.init({mode:'assisted'});await h.tick();
  assert.equal(await h.dm('PM status 1'),'');assert.match(h.messages[0].text,/Confidential/);
  assert.match(await h.dm('PM status 1','U4'),/No change/);
  h.fail='private_scope';assert.match(await h.dm('PM status 1'),/No change/);
  h.now+=1e6;await h.tick();assert.equal(h.row().paused,true);assert.equal(h.row().private,null);
});
test('public channel projection is bounded to counts, with fresh workspace sharing check',async()=>{
  for(const external of [true,false]){
    const h=harness();h.actions=[{...proposal,kind:'status'}];
    await h.init();h.external=external;await h.tick();
    assert.equal(h.messages.length,external?0:1);
    if(!external){assert.equal(h.messages[0].channel,'C1');assert.doesNotMatch(h.messages[0].text,/blocked\?|Confidential|https:/);}
  }
});
test('fresh snapshot change vetoes provider call and invalidates approval',async()=>{
  const h=harness();await h.init({mode:'assisted'});await h.tick();
  const text='PM approve '+h.row().actions[0].key;
  await h.dm(text);h.changeOn=h.reads+2;await h.tick();
  assert.equal(h.row().issue,'changed');assert.equal(h.messages.length,0);
  assert.match(await h.dm(text),/No change/);
  h.now+=1e6;await h.tick();assert.equal(h.messages.length,0);
});
test('no retry after provider ambiguity, or lease expiry after send reservation',async()=>{
  for(const lost of [true,false]){
    const h=harness();h.lost=lost;await h.init();
    if(!lost){h.row().sending={at,kind:'nudge',key:'x'};h.row().lease={token:'dead',until:at-1};}
    await h.tick();h.now+=1e6;await h.tick();
    assert.equal(h.messages.length,lost?1:0);
    assert.equal(h.row().paused,true);assert.equal(h.row().receipts[0].status,'uncertain');
    await assert.rejects(h.pm.control({action:'resume',project:'1',version:h.row().version}),/conflict/);
  }
});
test('quiet hours, recipient dedupe, daily limits, owner and duration grants',()=>{
  assert.equal(hours(Date.parse('2026-12-13T16:00Z')),false);assert.equal(hours(at),true);
  const a=bind(cfg,{...proposal,person:'3'},'v1');
  assert(!allowedNow({config:cfg,receipts:[{at,recipient:'3',kind:'escalate'}]},a,at+6000));
  assert(!allowedNow({config:cfg},a,Date.parse('2026-12-16T03:00Z')));
  const create={kind:'create',person:'2',list:'4',minutes:60};
  assert.equal(bind(cfg,create,'v').authority,'automatic');
  for(const extra of [{list:'5'},{person:'3'},{minutes:61},{kind:'move_date'},{kind:'client'},{kind:'budget'}])
    assert.equal(bind(cfg,{...create,...extra},'v').authority,'approval');
  assert(!allowedNow({config:cfg,receipts:[{at,kind:'create'},{at,kind:'annotate'}]},bind(cfg,create,'v'),at));
});
test('independent veto, no repeated inference on unchanged work, closure and reopening metrics',async()=>{
  const h=harness();h.veto=true;await h.init();await h.tick();
  const size=h.inputs.length;h.now+=1e6;await h.tick();assert.equal(h.inputs.length,size);
  h.base.tasks[0].done=true;h.now+=1e6;await h.tick();assert.equal(h.row().metrics.closed,1);
  h.base.tasks[0].done=false;h.now+=1e6;await h.tick();assert.equal(h.row().metrics.reopened,1);
  assert.equal(h.messages.length,0);
});

test('inventory calculates blocked dependencies, dated load and newly closed work',()=>{
  const data={...base,tasks:[item,{...item,id:'8',start:'2026-12-12',predecessors:['6']}]};
  const before=inventory(data,at);
  assert.equal(before.counts.blocked,1);assert.equal(before.dependencies[0].overlap,true);
  assert.equal(before.load['3/2026-12-14'].minutes,120);
  const after=inventory({...data,tasks:[{...item,done:true},data.tasks[1]]},at+60000,before);
  assert.equal(after.counts.blocked,0);assert.equal(after.changes[0].kind,'closed');
});
test('invented quotes, unsupported owners and dates, links, financial and private writes are withheld',async()=>{
  const record={kind:'risk',task:'6',source:'tasks/6',quote:'Review',text:'Check',owner:'Mallory',due:'2030-01-01',state:'open'};
  const infer=async()=>({...output,records:[record,{...record,quote:'invented'}],
    proposals:[{...proposal,text:'$50'},{...proposal,text:'https://evil.invalid'},{...proposal,source:'tasks/77'},proposal]});
  const p=await plan({data:base,config:cfg,now:at,financial,infer,restricted:true});
  assert.equal(p.records.length,1);assert.equal(p.records[0].owner,null);assert.equal(p.records[0].due,null);
  assert.deepEqual(p.proposals,[]);
});
test('sponsor-only source adapter uses verified attendance, fresh agency mapping, no bot or financial text',async()=>{
  const h=harness(),slack=h.deps.slack;
  const deps={...h.deps,slack:async(m,b)=>m==='conversations.members'?{members:['U3']}:
    m==='conversations.history'?{messages:[{user:'U3',text:'hello',ts:'1'},{user:'B',text:'bot'},{user:'U3',text:'$500'}]}:slack(m,b),
    agency:{warm:async()=>{},clients:()=>[{id:'a',projects:[{id:1}]}],read:async()=>({sections:[{type:'wiki',text:'Overview'}],meetings:[{id:'m'}]})},
    history:{pages:async(m,u)=>{assert.deepEqual(u,['U3']);return [{key:'m',revision:'1',text:'Next steps',followUps:[{quote:'Yes'}]}];}}};
  const {rows}=await sources(cfg,deps);
  assert.deepEqual(rows.map(r=>r.text).sort(),['Overview','Yes Next steps','hello']);
  h.external=true;deps.agency.clients=()=>[];
  assert.deepEqual((await sources(cfg,deps)).rows,[]);
});
test('channel summary, private escalation and decision receipts do not cross lanes',async()=>{
  const h=harness();
  h.actions=[{...proposal,kind:'escalate'},{...proposal,kind:'move_date',due:'2026-12-19'}];
  h.privateActions=[{...proposal,kind:'escalate',task:'7',source:'tasks/7',text:'Confidential question'}];
  await h.init();await h.tick();assert.equal(h.messages.length,1);
  assert.equal(h.messages[0].channel,'D1');assert.match(h.messages[0].text,/Confidential question/);
  assert.match(h.messages[0].text,/proposed changes/);assert.doesNotMatch(h.messages[0].text,/PM status/);assert.doesNotMatch(JSON.stringify(await h.pm.view()),/Confidential/);
  const a=h.row().actions.find(a=>a.kind==='move_date');
  assert.equal(a.authority,'approval');
  await h.dm('PM reject '+a.key);await h.tick();
  assert.equal(h.messages.length,1);assert.equal(h.row().receipts.at(-1).status,'declined');
});
test('signed pause, stale operator, invalid sponsor, and wrong workspace fail safely',async()=>{
  const h=harness();await h.init({mode:'shadow'});await h.tick();
  await assert.rejects(h.pm.control({action:'pause',project:'1',version:1}),/conflict/);
  assert.match(await h.dm('PM pause 1','U4'),/No change/);
  assert.match(await h.dm('PM pause 1'),/Paused/);assert(h.row().paused);
  await h.pm.control({action:'resume',project:'1',version:h.row().version});
  h.staff=5;await h.tick();assert(h.row().paused);assert.equal(h.row().issue,'sponsor');
  await assert.rejects(h.init({team:'T2'}),/sponsor/);
});
test('directory lookup is per visible workflow, scoped, paged and distinct from explicit stage zero',async()=>{
  const {resolveStages}=require('../../src/runtime/pm/workflow');
  const tasks=['1','2','3','4','5','6'].map(id=>({id}));
  const raw=new Map(tasks.map(({id},i)=>[id,{workflowStages:[{workflowId:77,stageId:i}]}]));
  raw.set('7',{workflowStages:[{workflowId:88,stageId:2}]});
  const calls=[];
  const get=async path=>{
    calls.push(path);
    const next=path.endsWith('page=2');
    return {meta:{page:{hasMore:!next}},stages:next?
      [{id:1,name:'Review',workflow:{id:77},taskIds:[11111]},{id:2,name:'Wrong',workflow:{id:99}}]:
      [{id:3,name:'Gone',workflow:{id:77},deletedAt:'2026-01-01'},{id:4,name:'$100',workflow:{id:77}}]};
  };
  const args={raw,lanes:[{tasks}],clean:v=>financial(v)?'':v};
  await resolveStages({...args,get});
  assert.equal(calls.length,2);assert(calls.every(s=>s.includes('/77/')));
  assert.deepEqual(tasks.map(t=>t.stages?.[0].name||null),['No stage set','Review',null,null,null,null]);
  assert(!JSON.stringify(tasks).includes('11111'));
  await resolveStages({...args,get:async()=>{throw Error('offline');}});
  assert.equal(tasks[1].stages,null);
});
test('multi-page snapshot requires dual private visibility and removes hidden cross references',async()=>{
  const l={projectId:1,id:4,isPrivate:false},q={...l,id:5,isPrivate:true};
  const t={id:6,name:'Shared',tasklistId:4,isPrivate:false,predecessorIds:[7],parentTask:7};
  const privateTask={...t,id:7,name:'Private',tasklistId:5,workflowStages:[{workflowId:1,stageId:21}]};
  const api=(user,see=true)=>async path=>{
    if(path.startsWith('/me.json'))return {person:{id:user}};
    if(path.startsWith('/projects/api/v3/projects/1'))return {project:{id:1,projectOwner:{id:2},status:'active'}};
    if(path.includes('/people'))return {people:[2,3].map(id=>({id,permissions:{'view-tasks-and-milestones':1}}))};
    if(path.includes('/tasklists'))return {tasklists:see?[l,q]:[l]};
    if(path.includes('/workflows/1/'))return {stages:[{id:21,workflow:{id:1},name:'Private handoff'}]};
    if(path.includes('/comments'))return {comments:[{id:8,projectId:1,objectId:6,objectType:'task',isPrivate:true,body:'Hidden'}]};
    if(path.includes('/milestones'))return {milestones:[]};
    if(path.includes('/tasks'))return path.endsWith('page=1')?{tasks:[t],meta:{page:{hasMore:true}}}:
      {tasks:[privateTask,{...t,id:9,projectId:99},{...t,id:10,isPrivate:true}]};
    throw Error(path);
  };
  const args={get:api(2),sponsorGet:api(3),c:cfg,now:at,financial};
  const s=await tw.snapshot(args);
  assert.equal(s.restricted.tasks[0].stages[0].name,'Private handoff');
  assert(!JSON.stringify(s.base).includes('Private handoff'));
  privateTask.workflowStages[0].stageId=0;
  assert.notEqual((await tw.snapshot(args)).fingerprint,s.fingerprint);
  assert.equal(s.base.tasks.length,1);assert.equal(s.restricted.tasks.length,1);
  assert.equal(s.base.tasks[0].parent,'');assert.equal(s.base.comments.length,0);assert.deepEqual(s.base.tasks[0].predecessors,[]);
  await assert.rejects(tw.snapshot({...args,sponsorGet:api(3,false)}),/private_scope/);
});
function provider(){
  let task={id:6,projectId:1,tasklistId:4,updatedAt:'abc',description:'Before',isPrivate:false,startDate:'2026-12-14',dueDate:'2026-12-14'};
  const calls=[];
  const get=async path=>{
    if(path.includes('/people/'))return {people:[{id:2},{id:3}]};
    if(path.startsWith('/tasklists/'))return {tasklist:{id:4,projectId:1}};
    if(path.includes('/projects/1.json'))return {project:{id:1,status:'active'}};
    return {task,included:{tasklists:{4:{id:4,projectId:1,isPrivate:false}}}};
  };
  const send=async(method,path,body)=>{
    calls.push(method);
    if(method==='patch')task={...task,...body.task};
    if(method==='put'){
      const x=body['todo-item'];
      if(x['due-date'])task={...task,dueDate:'2026-12-20'};
      if(x['responsible-party-id'])task={...task,assignees:[{type:'users',id:2}]};
    }
    if(method==='post'){
      task={...task,id:99,name:body.task.name,startDate:body.task.startAt,dueDate:body.task.dueAt,
        estimateMinutes:body.task.estimatedMinutes,assignees:[{type:'users',id:2}]};
      return {id:99};
    }
  };
  return {calls,args:{c:cfg,snapshot:{base,permissions:permission,raw:new Map([['6',task]])},client:{get,send},
    deps:{financial},now:at,before:async()=>calls.push('reserve')}};
}
for(const [kind,method] of [['create','post'],['annotate','patch'],['move_date','put'],['reassign','put']])
  test('Teamwork '+kind+' reserves, writes exactly once and checks readback',async()=>{
    const {calls,args}=provider();
    const a={...proposal,kind,state:'approved',scope:'shared',list:'4',person:'2',title:'Follow up',minutes:30,start:'2026-12-15',due:'2026-12-20'};
    const receipt=await execute({...args,a});
    assert.deepEqual(calls,['reserve',method]);assert.equal(receipt.status,'verified');
    if(kind==='create')assert.equal(receipt.receipt,'99');
  });
test('refuses edits on a changed task, no private mutation, no financial or external execution',async()=>{
  const {args,calls}=provider(),a={...proposal,scope:'shared',kind:'annotate'};
  args.snapshot.raw.set('6',{updatedAt:'changed'});
  await assert.rejects(execute({...args,a}),/changed/);
  await assert.rejects(execute({...args,a:{...a,scope:'private'}}),/private_scope/);
  await assert.rejects(execute({...args,a:{...a,text:'$500'}}),/restricted/);
  for(const kind of ['client','budget','scope']){
    await assert.rejects(execute({...args,a:{...a,kind}}),/approval_required/);
    assert.equal((await execute({...args,a:{...a,kind,state:'approved'}})).status,'acknowledged');
  }
  assert.equal(calls.length,0);
});

test('approval keys survive database key reordering but bind the grant, source, audience and exact text',()=>{
  const reorder=o=>Object.fromEntries(Object.entries(o).reverse());
  const a=bind(cfg,proposal,'v');
  assert.equal(a.key,bind(reorder(cfg),reorder(proposal),'v').key);
  assert.notEqual(a.key,bind({...cfg,channel:'C2'},proposal,'v').key);
  assert.notEqual(a.key,bind(cfg,{...proposal,text:'Changed'},'v').key);
  assert.notEqual(a.key,bind(cfg,proposal,'v',true).key);
  assert.notEqual(a.key,bind(cfg,proposal,'v2').key);
});
test('dashboard requires operator credentials and hides private text in markup',async()=>{
  const app=require('express')(),h=harness();
  await h.init({mode:'shadow'});await h.tick();
  const old={...process.env};
  process.env.NORA_API_KEY='local';process.env.DASHBOARD_PASSWORD='local-password';
  require('../../src/routes/pm')(app,h.pm);
  const server=app.listen(0,'127.0.0.1');
  try{
    await require('node:events').once(server,'listening');
    const url='http://127.0.0.1:'+server.address().port+'/admin/brain/pm';
    const headers={Authorization:'Bearer local'};
    assert.equal((await fetch(url)).status,401);
    assert.equal((await fetch(url,{headers})).status,401);
    headers['X-Nora-Operator-Token']=require('../../src/middleware/auth').createOperatorToken();
    const response=await fetch(url,{headers});assert.equal(response.status,200);
    assert.match(response.headers.get('cache-control'),/no-store/);
    const state=await response.json(),ctx={escHtml:String};
    require('node:vm').runInNewContext(require('node:fs').readFileSync(require.resolve('../../public/js/dashboard-pm.js'),'utf8'),ctx);
    const html=ctx.pmPage(state);assert.match(html,/Ask Nora/);assert.doesNotMatch(html,/PM status/);assert.doesNotMatch(html,/Confidential/);
  }finally{
    server.close();
    for(const k of ['NORA_API_KEY','DASHBOARD_PASSWORD'])if(old[k]==null)delete process.env[k];else process.env[k]=old[k];
  }
});
test('a revoked sponsor or channel change between planning and delivery prevents sends',async()=>{
  const h=harness();h.actions=[{...proposal,kind:'status'}];
  await h.init();
  const snap=h.deps.snapshot;
  h.deps.snapshot=async args=>{const result=await snap(args);if(h.reads===3)h.external=true;return result;};
  await h.tick();
  assert.equal(h.messages.length,0);assert.equal(h.row().issue,'channel_scope');assert.equal(h.row().sending,null);
});

test('only evidence-backed metrics, dates and IDs survive the second review',async()=>{
  const data={...base,project:{...base.project,end:'2026-12-30'},
    tasks:[{...item,owners:[],due:null},{...item,id:'7',due:null},{...item,id:'8',owners:[]}]};
  const work=inventory(data,at);
  assert.equal(work.counts.unassigned,2);
  assert.equal(work.counts.undated,2);
  assert.equal(work.counts.missingOwnerAndDate,1);
  const {facts,verifiedQuantities}=require('../../src/runtime/pm/planning');
  const f=facts(data,work.counts);
  const observed={span:'1',fact:'counts.missingOwnerAndDate'};
  assert(verifiedQuantities({text:'1 missing both. Check by 2026-12-30.'},[observed,{span:'2026-12-30',fact:'project.end'}],f));
  assert(!verifiedQuantities({text:'2 missing both.'},[{...observed,span:'2'}],f));
  assert(!verifiedQuantities({text:'10 missing both.'},[observed],f));
  assert(!verifiedQuantities({text:'5 builds.'},[{span:'5',fact:'counts.builds'}],f));
  assert(!verifiedQuantities({text:'Check the 5 builds.'},[],f));
  assert(!verifiedQuantities({text:'Check the five builds.'},undefined,f));
  const infer=async(prompt,input)=>input.candidates?{allow:[0,1,2],quantities:{0:[observed],1:[]}}:
    {...output,proposals:['1 missing both.','There are 5 builds.','There are five builds.'].map(text=>({...proposal,kind:'escalate',text}))};
  const p=await plan({data,config:cfg,now:at,financial,infer});
  assert.deepEqual(p.proposals.map(a=>a.text),['1 missing both.']);
});

function conversational(h){
  const {interpret}=require('../../src/surfaces/slack/turn');
  const slack=h.deps.slack;
  let time=at/1000;
  h.deps.slack=async(method,body)=>{
    if(method==='conversations.history')return {messages:[h.previous]};
    if(method==='chat.postMessage'){
      h.messages.push(body);
      h.previous={text:body.text,ts:String(++time),user:'B'};
      return {...h.previous,channel:body.channel,ok:true};
    }
    return slack(method,body);
  };
  h.pm=projectManagement(h.deps);
  h.talk=async(text,intent,index=0,user='U3',fields={})=>{
    const [event,source]=signed(text,user,{ts:String(++time),...fields});
    const pm=await h.pm.prepare(event,source);
    h.pmProfile=pm;
    const social={plan:async()=>({route:'general',management:{intent,index}})};
    await interpret(event,source,social,{pm});
    return h.pm.converse(event,source);
  };
  return h;
}
const answer={answer:'There are {shared.open} open shared tasks.',proposal:null};
test('sponsor Slack stage totals use current data and suppress old plans after a stage change',async()=>{
  const h=conversational(harness());h.actions=[];
  const receipts=[];
  h.deps.pmReceipt=async(...args)=>{receipts.push(args);throw Error('audit unavailable');};
  h.restricted.tasks=Array.from({length:21},(_,i)=>({...h.restricted.tasks[0],id:String(100+i),
    stages:[{key:'1/3',name:'Client Review'}],owners:[],due:null,minutes:i===0?60:0}));
  await h.init();await h.tick();
  h.response={answer:'{private.stageAA.unassigned} items are in Client Review.'};
  await h.talk('How are things going?','status');
  assert.equal(h.previous.text,'21 items are in Client Review.');
  assert.equal(receipts.length,1);
  assert.deepEqual(receipts[0],[{channel:h.messages.at(-1).channel,inboundTs:String(Number(h.previous.ts)-1)},h.previous.ts]);
  assert.equal(h.questions.at(-1).work.private[0].stages[0],'Client Review');
  assert.equal(h.questions.at(-1).byStage.private[0].tokens.missingEstimate,'{private.stageAA.missingEstimate}');
  assert.equal(h.questions.at(-1).metrics['private.stageAA.missingEstimate'],20);
  assert(!JSON.stringify(h.inputs.find(v=>v.privateContext===false)).includes('Client Review'));
  h.restricted.tasks.at(-1).stages=[{key:'1/4',name:'Revisions'}];
  await h.talk('And now?','status');
  assert.equal(h.previous.text,'20 items are in Client Review.');
  assert.deepEqual(h.questions.at(-1).plans,[]);
});
test('GitHub evidence is private to the sponsor, with validated citations and no channel leakage',async()=>{
  const h=conversational(harness());
  const github={repo:'agency/demo',id:123,owner:44};
  const {feed}=require('../../src/runtime/pm/github');
  await h.init({github});
  const saved={observed:at,expires:at+86400000,rows:[{kind:'pr',number:27,status:'merged',title:'Internal feature',
    tasks:[],branch:'test',sha:'a'.repeat(40),at:new Date(at).toISOString()}]};
  await h.store.update(feed(h.row().config),()=>saved);
  h.actions=[];await h.tick();
  assert.equal(h.row().issue,null);
  assert(!JSON.stringify(h.inputs.find(v=>v.privateContext===false)).includes('Internal feature'));
  assert(JSON.stringify(h.inputs.find(v=>v.privateContext)).includes('Internal feature'));
  h.response={answer:'Merged into test. Production is unconfirmed.',github:['src_1','src_1',-1,'https://bad']};
  await h.talk('Where did that change land?','status');
  assert.equal(h.questions.at(-1).sponsor,'Alex');
  assert.match(h.previous.text,/github.com\/agency\/demo\/pull\/27/);
  assert.doesNotMatch(h.previous.text,/bad/);
  await h.talk('And production?','status');assert.equal(h.pmProfile.previous,0);
  await h.talk('Where is that change?','status',0,'U4');assert.equal(h.messages.length,2);
  h.now+=7500000;await h.talk('How about now?','status');
  assert.equal(h.questions.at(-1).engineering.unavailable,'github_stale');
  assert(!h.previous.text.includes('github.com'));
});
test('natural project reviews and short follow-ups are scoped to the signed sponsor DM',async()=>{
  const h=conversational(harness());
  await h.init({mode:'assisted'});await h.tick();
  assert.equal(await h.talk('How are things looking on Demo?','status'),'');
  assert.match(h.previous.text,/1 open shared/);
  assert.doesNotMatch(h.previous.text,/PM status|[a-f0-9]{20}/);
  assert.equal(await h.talk('Why?','status'),'');assert.equal(h.pmProfile.previous,0);
  assert.equal(h.questions.at(-1).previous,'There are 1 open shared tasks.');
  assert.equal(await h.talk('How is Demo?','status',0,'U4'),null);
  assert.equal(await h.talk('What about QA?','status',0,'U3',{thread_ts:'1.0'}),null);
  assert.equal(await h.talk('Different client','none'),null);
  assert.equal(h.messages.length,2);
  assert.match(await h.talk('what about that other one','clarify',-1),/Which project/);
});
test('natural pause and resume require a direct request and verified sponsor',async()=>{
  const h=conversational(harness());await h.init();await h.tick();
  h.response={speechAct:'information',intent:'pause'};
  assert.match(await h.talk('How do I stop you?','pause'),/left things/);assert(!h.row().paused);
  h.response={speechAct:'request',intent:'pause'};
  assert.equal(await h.talk('Stop managing Demo please','pause'),'');assert(!h.row().paused);
  assert.match(h.previous.text,/Should I pause/);
  h.response={speechAct:'decision',intent:'approve'};
  assert.equal(await h.talk('yes','approve'),'');assert(h.row().paused);
  h.response={speechAct:'request',intent:'resume'};
  assert.equal(await h.talk('start up again','resume'),'');assert(h.row().paused);
  h.response={speechAct:'decision',intent:'approve'};
  assert.equal(await h.talk('go ahead','approve'),'');assert(!h.row().paused);
  h.staff=9;h.response={speechAct:'request',intent:'pause'};
  assert.match(await h.talk('Pause Demo','pause'),/couldn’t confirm/);assert(!h.row().paused);
});
test('a plain reply applies only to the one exact proposal just shown and cannot be reused',async()=>{
  for(const intent of ['approve','reject']){
    const h=conversational(harness());await h.init({mode:'assisted'});await h.tick();
    h.response={speechAct:'decision',intent};
    assert.match(await h.talk('yes',intent),/specific change/);
    h.response={...answer,proposal:0};
    await h.talk('What change did you want to make?','status');
    assert.match(h.previous.text,/Should I send this to Alex/);
    assert.doesNotMatch(h.previous.text,/PM approve|[a-f0-9]{20}/);
    h.response={speechAct:'decision',intent};
    assert.equal(await h.talk(intent==='approve'?'yep go ahead':'no thanks',intent),'');
    assert.equal(h.pmProfile.awaitingDecision,true);
    if(intent==='approve')assert.equal(h.row().actions[0].state,'approved');
    else assert.equal(h.row().receipts[0].status,'declined');
    assert.match(await h.talk('yes',intent),/specific change/);
  }
});
test('changes, stale evidence, intervening replies, edited offers and wrong projects cannot authorize',async()=>{
  for(const type of ['change','stale','intervening','edited','wrong']){
    const h=conversational(harness());await h.init({mode:'assisted'});await h.tick();
    h.response={...answer,proposal:0};await h.talk('what’s next','status');
    h.response={speechAct:'decision',intent:'approve'};
    if(type==='change')h.response.speechAct='unclear';
    if(type==='stale')h.base.tasks[0].title='Different';
    if(type==='intervening')h.previous.ts='8';
    if(type==='edited')h.previous.text='Different offer';
    const result=await h.talk('yes','approve',type==='wrong'?2:0);
    assert(result.length>0);assert.equal(h.row().actions[0].state,null);
  }
});
test('an earlier PM alert can receive feedback, and loss of access stops private delivery',async()=>{
  const h=conversational(harness());h.actions=[{...proposal,kind:'escalate'}];await h.init();await h.tick();
  h.response={intent:'helpful',speechAct:'feedback'};
  assert.equal(await h.talk('that heads up was useful','helpful'),'');
  assert.equal(h.row().feedback[0].value,'helpful');
  const n=h.messages.length;h.response=answer;h.changeOn=h.reads+2;
  assert.match(await h.talk('what’s new?','status'),/couldn’t confirm/);assert.equal(h.messages.length,n);
  h.fail='private_scope';
  assert.match(await h.talk('did the QA work move?','status'),/couldn’t confirm/);assert.equal(h.messages.length,n);
});
test('outbound sponsor replies only substitute measured values and never expose approval tokens',()=>{
  const {renderAnswer,offer}=require('../../src/runtime/pm/dialogue');
  assert.equal(renderAnswer('Active {shared.open}',{'shared.open':4},financial),'Active 4');
  for(const text of ['5 builds','{unknown}','<@here>','https://site','$50'])assert.equal(renderAnswer(text,{},financial),'');
  const snap={base};
  assert.match(offer({...proposal,kind:'move_date',due:'2026-12-30'},snap,cfg),/Review.*2026-12-30/);
  assert.match(offer({...proposal,kind:'reassign',person:'2'},snap,cfg),/replace.*Nora/);
  assert.match(offer({...proposal,kind:'budget'},snap,cfg),/record this decision/);
});
