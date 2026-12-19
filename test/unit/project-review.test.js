'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const {verifySlackRequest}=require('../../src/runtime/source-attestation');
const {socialControl}=require('../../src/runtime/brain/affect/social');
const {slackConversationPolicy}=require('../../src/surfaces/slack/conversation-policy');
const {projectReview,markLinks,projectId,summary,unavailable}=require('../../src/surfaces/slack/project-review');
const base=process.env.TEAMWORK_BASE_URL='https://agency.teamwork.com';
const url=base+'/app/projects/123/tasks/table';
const text="Here's the project <"+url+'|'+url+'>';
const ask='How would you feel about being the PM on the Moon project?';
const financial=s=>/restricted/.test(s);
function signed(text,fields={}) {
  const event={type:'message',channel:'D1',channel_type:'im',user:'U1',ts:'1.2',text,...fields};
  const body={event,team_id:'T',event_id:'Ev'},rawBody=Buffer.from(JSON.stringify(body));
  const timestamp=String(Math.floor(Date.now()/1000));
  const signature='v0='+crypto.createHmac('sha256','test').update('v0:'+timestamp+':').update(rawBody).digest('hex');
  return verifySlackRequest({body,rawBody,timestamp,signature,signingSecret:'test'}).attestation;
}
const history=items=>items.map((content,i)=>({role:i%2?'assistant':'user',content}));
test('a signed task list DM resolves only the linked shared tasks, recurrence and missing due dates',async()=>{
  const {linkedTasks,unavailable}=require('../../src/surfaces/slack/linked-tasks');
  const href=base+'/app/tasklists/7/table',text='Can you make these repeat monthly? <'+href+'|table>';
  assert.equal(markLinks(text),'Can you make these repeat monthly? [Teamwork task list link]');
  const list={id:7,isPrivate:false,projectId:3,status:'new'};
  const task={id:8,name:'Plan',tasklist:{id:7,meta:{projectId:3}},status:'new',isPrivate:0,sequenceId:1,dueDate:'2027-01-31'};
  const page={tasks:[task,{...task,id:9,parentTaskId:8},{...task,id:10,sequenceId:null,dueDate:null}],
    meta:{page:{count:3,hasMore:false}},included:{taskSequences:{1:{id:1,frequency:'monthly',monthlyRepeatType:'lastDayOfMonth',endDate:null}}}};
  const perms={active:true,canAccess:true,isArchived:false,inOwnerCompany:true,viewTasksAndMilestones:true};
  const calls=[];
  const get=async path=>{
    calls.push(path);
    if(path==='/projects/api/v3/tasklists/7.json')return {tasklist:list};
    if(path==='/projects/api/v3/projects/3/people/11.json?include=permissions')
      return {person:{id:11},included:{projectPermissions:{11:perms}}};
    assert.match(path,/^\/projects\/api\/v3\/tasklists\/7\/tasks\.json\?/);
    return page;
  };
  const opts={source:signed(text),text,urls:[href],get,access:{verifiedStaff:async()=>[{person:{id:11}}]},financial};
  assert.equal(await linkedTasks({...opts,urls:[href.replace('agency','other')]}),undefined);
  assert.equal((await linkedTasks({...opts,text:text+'!'})).fallback,unavailable);
  assert.equal((await linkedTasks({...opts,source:signed(text,{channel_type:'channel'})})).fallback,unavailable);
  assert.equal(calls.length,0);
  const result=await linkedTasks(opts);
  assert.equal(result.rows[0].repeat,'Monthly (last day of the month)');
  assert.equal(result.rows[1].inheritsFrom,8);
  assert.equal(result.rows[2].due,null);
  const status=require('../../src/surfaces/slack/linked-tasks').snapshot(result.rows);
  assert.match(status,/Monthly \(last day of the month\)/);
  assert.match(status,/no due date/);
  assert.match(status,/inherit/);
  assert.ok(await result.valid());
  perms.viewTasksAndMilestones=false;
  assert.equal(await result.valid(),false);
  assert.equal((await linkedTasks(opts)).fallback,unavailable);
  perms.viewTasksAndMilestones=true;
  for(const change of [{isPrivate:1},{lockdownId:9},{name:'restricted'},{tasklistId:4},{projectId:2}]){
    page.tasks[0]={...task,...change};
    assert.equal((await linkedTasks(opts)).fallback,unavailable);
  }
  page.tasks[0]=task;page.meta.page.hasMore=true;
  assert.equal((await linkedTasks(opts)).fallback,unavailable);
});
const data={
  included:{tasklists:{1:{name:'Sprint',isPrivate:false,projectId:123},2:{name:'Secret',isPrivate:true,projectId:123}}},
  tasks:[{id:1,tasklistId:1,isPrivate:false,status:'new',dueDate:'2026-12-14',assignees:[{id:9,type:'users'}]},
    {id:2,tasklistId:1,isPrivate:false,status:'active',dueDate:'2026-12-15',assignees:[]},
    {id:3,tasklistId:2,isPrivate:false,status:'new',assignees:[]},
    {id:4,tasklistId:1,isPrivate:true,status:'new'},{id:5,tasklistId:1,isPrivate:false,status:'new',projectId:456}]
};
function fixture() {
  const paths=[],projects=[{id:123,name:'Moon Development',status:'active'},{id:456,name:'Moon Integration',status:'active'}];
  const state={staff:true,member:true};
  const access={verifiedStaff:async(ids,team)=>state.staff && ids[0]==='U1' && team==='T' ? [{person:{id:9}}]:null};
  const get=async path=>{
    paths.push(path);
    if(path.endsWith('/people/9.json'))return {people:state.member?[{id:9}]:[]};
    if(path.includes('searchTerm='))return {projects};
    if(path.endsWith('/123.json'))return {project:projects[0]};
    if(path.endsWith('/456.json'))return {project:projects[1]};
    if(path.startsWith('/projects/api/v3/tasks.json?projectIds=123&'))return data;
    throw Error('unexpected path');
  };
  const review=(extra={})=>projectReview({source:signed(text),text,access,get,financial,
    decision:{focus:'last'},history:history(['Earlier news','Old answer',ask,'Which one?',text]),now:new Date('2026-12-15T15:00:00Z'),...extra});
  return {state,paths,review,projects};
}
test('a flagged linked project title is redacted without reporting a false membership denial',async()=>{
  for(const title of ['Website Retainer 2027','Website budget $1000']){
    const {projects,state,review}=fixture();
    projects[0].name=title;
    const financial=s=>s.includes(title);
    const r=await review({financial});
    assert.equal(r.evidence.sharedOpen,2);
    assert.equal(r.message.content.includes(title),false);
    state.member=false;
    assert.equal(await r.valid(),false);
    assert.equal((await review({financial})).fallback,unavailable);
  }
});
test('read-only perspective preserves the request, never an unrelated conversation or private list',async()=>{
  const {review,paths,state}=fixture();
  const r=await review();
  assert.equal(r.evidence.sharedOpen,2);
  assert.deepEqual(r.evidence.lists,[{list:'Sprint',open:2,pastDue:1,dueToday:1,unassigned:1,undated:0,assignedToRequester:1}]);
  assert.deepEqual(JSON.parse(r.message.content).previousQuestions,[ask]);
  assert.doesNotMatch(r.message.content,/Earlier news|Old answer|Secret|Which one/);
  assert.ok(paths[0].endsWith('/people/9.json'));
  assert.equal(await r.valid(),true);
  state.member=false;
  assert.equal(await r.valid(),false);
});
test('a new link keeps the immediate question even if the router overestimates the window',async()=>{
  const {review}=fixture();
  const r=await review({decision:{focus:'conversation'}});
  assert.deepEqual(JSON.parse(r.message.content).previousQuestions,[ask]);
});
test('the appraisal sees a typed reference, never a URL, and cannot authorize writes',async()=>{
  const social=socialControl({financial,policy:()=>({on:()=>true}),assess:async({dialogue})=>{
    assert.match(dialogue.latestUtterance,/Teamwork project link/);
    assert.doesNotMatch(dialogue.latestUtterance,/agency|123/);
    return {move:'reflect',event:'routine',route:'project_review',initiative:false,focus:'last',workload:'none'};
  }});
  const d=await social.plan(text);
  assert.equal(d.kind,'project_review');
  assert.equal(slackConversationPolicy(d).attachLiveTools,false);
  assert.ok(social.dialoguePrompt(d));
  assert.equal(d.signals.socialOnly,undefined);
});
test('two authorized matches need a choice, a fabricated label cannot discover projects',async()=>{
  const {review,paths}=fixture();
  const run=projectLabel=>review({text:ask,source:signed(ask),decision:{focus:'current',projectLabel}});
  assert.equal((await run('Sun')).evidence,undefined);
  assert.equal(paths.length,0);
  const result=await run('moon');
  assert.equal(result.evidence.choices.length,2);
  assert.ok(!paths.some(p=>p.includes('tasks.json')));
});
test('a project link has to belong to the configured site and signed DM',async()=>{
  const {review,paths,state}=fixture();
  for(const link of [url.replace('agency.','other.'),url.replace('https','http'),url.replace('agency.','x@agency.'),url.replace('/123','/12x')]){
    assert.equal(projectId(link),undefined);
    assert.doesNotMatch(markLinks('<'+link+'|'+url+'>'),/Teamwork project link/);
    assert.equal((await review({source:signed(link),text:link})).evidence,undefined);
  }
  for (const source of [signed('other'),signed(text,{channel_type:'channel'}),null]) {
    assert.equal((await review({source})).fallback,unavailable);
  }
  state.staff=false;
  assert.equal((await review()).fallback,unavailable);
  assert.equal(paths.length,0);
  state.staff=true;state.member=false;
  assert.equal((await review()).fallback,unavailable);
  assert.equal(paths.length,1);
});
test('a follow-up re-reads the linked project and a staff revocation blocks delivery',async()=>{
  const {review,state}=fixture();
  const question='What would you tackle first?';
  const r=await review({text:question,source:signed(question),decision:{focus:'conversation',projectLabel:'moon'},
    history:history([ask,'Which one?',text,'I can help.',question])});
  assert.equal(r.evidence.project.id,'123');
  state.staff=false;
  assert.equal(await r.valid(),false);
});
test('an incomplete response and filtered lists cannot masquerade as all work',()=>{
  const s=summary({...data,meta:{page:{hasMore:true}}},123,'2026-12-15',()=>true);
  assert.equal(s.partial,true);
  assert.equal(s.sharedOpen,0);
});
