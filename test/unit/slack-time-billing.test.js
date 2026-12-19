'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {createHmac} = require('node:crypto');
const {verifySlackRequest} = require('../../src/runtime/source-attestation');
const {timeBilling} = require('../../src/surfaces/slack/time-billing');

const all = {project_id:8,scope:'project',billable:true};
function fixture(options={}) {
  const logs = [1,2,3].map(id=>({id,projectId:8,userId:id===2?20:10,minutes:20,updatedAt:'1',isLocked:false,
    deleted:false,verified:false,projectBillingInvoiceId:null,projectBillingInvoice:null,
    isBillable:id===3,billable:id===3,description:'private',costRate:42}));
  const state = {id:10,time:0,logs,admin:true,writes:[],permissions:{active:true,canAccess:true,isArchived:false,
    inOwnerCompany:true,viewTime:true,addTime:true,viewAllTimeLogs:true}};
  const records = new Map();
  const store = {read:async key=>records.get(key),update: async (key,fn)=>{
    const value=fn(records.get(key));
    if (value) records.set(key,value);
    return {changed:!!value,value};
  }};
  const get = async url=>{
    if (url.includes('/projects/9/people/')) {
      const id=Number(url.match(/people\/(\d+)/)[1]);
      return {person:{id,firstName:'Taylor',lastName:'Test',timezone:'America/Chicago'},
        included:{projectPermissions:{[id]:{projectAdministrator:state.admin,...state.permissions,...state.destination}}}};
    }
    if(url.endsWith('/projects/9.json'))return {project:{id:9,status:'active',name:'Opportunity',timelogRequiresTask:!!state.needsTask}};
    if(url.endsWith('/tasks/44.json'))return {task:{id:44,name:'Intake',status:'new',isPrivate:false,tasklist:{id:51,meta:{projectId:9}},...state.task}};
    if(url.endsWith('/tasklists/51.json'))return {tasklist:{id:51,projectId:9,status:'new',isPrivate:false,...state.list}};
    if (url.includes('/people/')) return {person:{id:state.id,isAdmin:state.site===true},
      included:{projectPermissions:{[state.id]:{projectAdministrator:state.admin,...state.permissions}}}};
    if (url.endsWith('/projects/8.json')) return {project:{name:'Learn',id:8,status:'active'}};
    if (url.includes('/time.json?')) {
      const i=Number(new URL(url,'https://teamwork.test').searchParams.get('page'))-1;
      return {timelogs:logs.slice(i*2,i*2+2),meta:{page:{pageOffset:i,hasMore:(i+1)*2<logs.length,count:logs.length+(state.partial?1:0)}}};
    }
    return {timelog:{...logs.find(t=>url==='/projects/api/v3/time/'+t.id+'.json')}};
  };
  const send = async (method,url,body)=>{
    state.writes.push({method,url,body});
    if (method==='put') {
      for (const row of logs) if (row.id!==state.ignore) row.isBillable=row.billable=body.isBillable;
      return;
    }
    if (state.conflict) throw {response:{data:{errors:[{code:'TIME_APPROVAL_APPROVED'}]}}};
    const t=logs.find(t=>url==='/projects/api/v3/time/'+t.id+'.json');
    if (t.id===state.ignore) return;
    if(body.timelog.projectId)Object.assign(t,body.timelog,state.after);
    else t.billable=t.isBillable=body.timelog.isBillable;
    if (state.timeout) throw Error('timeout');
  };
  state.notices=[]; state.posts=[];
  const api = timeBilling({store,get,send,botId:()=>'UNORA',history:async()=>state.historyRows,
    slack:async(method,payload)=>{
      assert.equal(method,'chat.postEphemeral');
      if(state.fail)throw Error('unavailable');
      state.notices.push(payload);
    },post:async(ctx,text)=>state.posts.push(text),now:()=>state.time,financial:()=>false,
    access:{verifiedStaff:async()=>state.id?[{person:{id:state.id}}]:null}, ...options});
  let n=0;
  async function dm(text,override={},tamper=false) {
    const event={type:'message',channel_type:'im',channel:'D1',user:'U1',ts:'1783960200.'+(100+n++),text,...override};
    const body={type:'event_callback',event_id:'Ev'+n,team_id:'T1',event_time:1783960200,event};
    const rawBody=Buffer.from(JSON.stringify(body)), timestamp='1783960200', signingSecret='unit-test';
    const signature='v0='+createHmac('sha256',signingSecret).update('v0:'+timestamp+':').update(rawBody).digest('hex');
    const {attestation:source}=verifySlackRequest({body,rawBody,timestamp,signature,signingSecret,now:new Date('2026-07-13T16:30:00Z')});
    state.historyRows=[state.last,event].filter(Boolean);
    state.last=event;
    const result=await api.inbound(tamper?{...event,text:'edited'}:event,source);
    const defs=[],exec={};
    api.attach(defs,exec,source);
    return {result,defs,async propose(input,tool='teamwork_preview_time_billing') {
      await exec[tool](input);
      const text=api.review(source);
      if(text) state.last={text,user:'UNORA',ts:String(Number(event.ts)+0.0001)};
      return text;
    }};
  }
  const preview=async(input=all)=>(await dm('Please change the billing flag')).propose(input);
  const confirm=async(code,override)=>(await dm(code,override)).result;
  const code = text=>{
    const p=[...records.values()].find(p=>p.code && p.question===text);
    return p && 'Confirm time '+p.code;
  };
  return Object.assign(state,{preview,confirm,dm,code,button:api.button});
}

test('review across pages is read only, signed, scoped, single-use and has no financial or log details',async()=>{
  const f=fixture();
  const review=await f.preview();
  assert.match(review,/mark 2 time entries billable/);
  const c=f.code(review);
  assert.ok(c);
  // The random confirmation token can itself contain the digits of a masked value.
  assert.doesNotMatch(review.replace(c,''),/private|42|costRate/);
  for (const o of [{user:'U2'},{channel:'D2'},{channel_type:'channel'},{bot_id:'B'},{subtype:'message_changed'}]) await f.confirm(c,o);
  for (const txt of ['yes','no','quote '+c,c+' please']) await f.confirm(txt);
  assert.equal(f.writes.length,0);
  const results=await Promise.all([f.confirm(c),f.confirm(c)]);
  assert.equal(results.filter(r=>r.includes('verified 2 of 2')).length,1);
  assert.deepEqual(f.writes,[1,2].map(id=>({method:'patch',url:'/projects/api/v3/time/'+id+'.json',body:{timelog:{isBillable:true}}})));
  assert.match(await f.preview(),/3 already billable/);
});
test('unsigned, tampered and non-DM messages cannot use the DM preview path',async()=>{
  const f=fixture();
  for (const o of [{channel_type:'mpim'},{channel:'C1'},{app_id:'A'},{subtype:'message_changed'}])
    assert.equal((await f.dm('request',o)).defs.length,0);
  assert.equal((await f.dm('request',{},true)).defs.length,0);
});
test('staff can change their own entries but cannot expand scope or see other staff logs',async()=>{
  const f=fixture();
  f.admin=false;
  assert.equal(f.code(await f.preview()),undefined);
  assert.equal(f.code(await f.preview({...all,scope:'entries',entry_ids:[2]})),undefined);
  await f.confirm(f.code(await f.preview({...all,scope:'mine'})));
  assert.equal(f.writes.length,1);
  assert.match(f.writes[0].url,/\/1.json$/);
  assert.match(await f.confirm(f.code(await f.preview({...all,scope:'entries',entry_ids:[1],billable:false}))),/non-billable/);
  assert.equal(f.logs[0].isBillable,false);
});
test('only editable time entries are proposed and explicit filters never widen',async()=>{
  const f=fixture();
  for(const patch of [{verified:true},{projectBillingInvoiceId:99},{isLocked:true},{deleted:true},{isLocked:undefined},{billable:true}]) {
    const before={...f.logs[0]};
    Object.assign(f.logs[0],patch);
    assert.match(await f.preview(),/1 protected[\s\S]*mark 1 time entry/);
    f.logs[0]=before;
  }
  for(const patch of [{scope:'entries',entry_ids:[4]},{scope:'entries'},{entry_ids:[1]},{date:'yesterday'},{billable:'true'},{project_id:'8'}])
    assert.equal(f.code(await f.preview({...all,...patch})),undefined);
  f.partial=true;
  assert.equal(f.code(await f.preview()),undefined);
});
test('expiry, replaced proposals, revoked access and changed identities prevent writes',async()=>{
  for(const patch of [{id:null},{id:30},{admin:false},{permissions:{}},{time:600001},{replace:true}]) {
    const f=fixture(), c=f.code(await f.preview());
    Object.assign(f,patch);
    if (patch.replace) await f.preview({...all,billable:false});
    await f.confirm(c);
    assert.equal(f.writes.length,0);
  }
});
test('changed, locked, moved and newly added logs never join an approved batch',async()=>{
  for(const changes of [{isLocked:true},{updatedAt:'2'},{userId:4},{projectId:9},{minutes:2}]) {
    const f=fixture(), c=f.code(await f.preview());
    Object.assign(f.logs[0],changes);
    f.logs.push({...f.logs[1],id:4});
    assert.match(await f.confirm(c),/verified 1 of 2.*skipped 1/);
    assert.equal(f.writes.length,1);
  }
});
test('project admins can review all, timeouts are reconciled, silent failure is reported',async()=>{
  const f=fixture();
  f.admin=false;
  f.permissions.projectAdministrator=true;
  f.ignore=1;
  f.timeout=true;
  assert.match(await f.confirm(f.code(await f.preview())),/verified 1 of 2.*verify 1/);
  assert.equal(f.writes.length,2);
});

const mention={type:'app_mention',channel:'C1',channel_type:undefined};
test('a signed channel mention keeps the review private and the button is bound to one requester',async()=>{
  const f=fixture();
  f.site=true;
  const turn=await f.dm('<@UNORA> change all the logs on Learn',mention);
  const publicReply=await turn.propose(all);
  assert.match(publicReply,/private review/);
  assert.doesNotMatch(publicReply,/Learn|Confirm time|project 8/);
  assert.equal(f.notices.length,1);
  const notice=f.notices[0];
  assert.equal(notice.channel,'C1');
  assert.equal(notice.user,'U1');
  assert.match(notice.text,/Learn/);
  assert.doesNotMatch(notice.text,/Confirm time|project 8|[a-f0-9]{12}/);
  const action={...notice.blocks[1].elements[0],action_ts:'1783960201.2100'};
  const payload={actions:[action],channel:{id:'C1'},team:{id:'T1'},user:{id:'U1'}};
  for(const change of [{channel:{id:'C3'}},{team:{id:'T2'}},{user:{id:'U2'}}])await f.button({...payload,...change});
  await f.confirm(f.code(notice.text));
  assert.equal(f.writes.length,0);
  await Promise.all([f.button(payload),f.button(payload)]);
  assert.deepEqual(f.writes,[{method:'put',url:'/time_entries.json',body:{projectId:'8',isBillable:true,
    invoicedType:'noninvoiced',billableType:'nonbillable'}}]);
  assert.equal(f.posts.length,1);
  assert.doesNotMatch(f.posts[0],/Learn|project 8|2 of 2/);
  assert.ok(f.notices.some(n=>n.text.includes('verified 2 of 2')));
});
test('channel code works for the original sender, never on casual, edited, duplicate or forged events',async()=>{
  const f=fixture();
  for (const o of [{type:'message'},{channel_type:'mpim'},{bot_id:'B'},{subtype:'message_changed'}])
    assert.equal((await f.dm('<@UNORA> test',{...mention,...o})).defs.length,0);
  assert.equal((await f.dm('no tag',mention)).defs.length,0);
  assert.equal((await f.dm('<@UNORA> request',mention,true)).defs.length,0);
  await (await f.dm('<@UNORA> update',mention)).propose(all);
  const text='<@UNORA> '+f.code(f.notices[0].text);
  await f.dm(text,{...mention,user:'U2'});
  assert.equal(f.writes.length,0);
  assert.match((await f.dm(text,mention)).result,/verified/);
  assert.equal(f.writes.length,2);
});
test('changed project scope or loss of site admin prevents filter-based changes',async()=>{
  for(const change of ['added','removed','edit','locked','permissions','missingPage']){
    const f=fixture(); f.site=true;
    const c=f.code(await f.preview());
    if(change==='added')f.logs.push({...f.logs[0],id:4});
    if(change==='removed')f.logs.shift();
    if(change==='edit')f.logs[1].minutes++;
    if(change==='locked')f.logs[1].isLocked=true;
    if(change==='permissions')f.site=false;
    if(change==='missingPage')f.partial=true;
    await f.confirm(c);
    assert.equal(f.writes.length,0,change);
  }
});
test('never bulk edit selected IDs, mine, or a project with restricted changes',async()=>{
  for(const patch of [{scope:'entries',entry_ids:[1]},{scope:'mine'},{}]){
    const f=fixture(); f.site=true;
    if (!patch.scope)f.logs[1].projectBillingInvoiceId=7;
    const c=f.code(await f.preview({...all,...patch}));
    await f.confirm(c);
    assert.equal(f.writes.length,1);
    assert.equal(f.writes[0].method,'patch');
  }
});
test('approval conflicts are distinct from an unknown update and bulk readback is mandatory',async()=>{
  const f=fixture();f.conflict=true;
  assert.match(await f.confirm(f.code(await f.preview())),/blocked 2 in approved timesheets/);
  f.site=true;
  f.ignore=3;
  const result=await f.confirm(f.code(await f.preview({...all,billable:false})));
  assert.equal(f.writes.at(-1).body.billableType,'billable');
  assert.match(result,/verified 0 of 1/);
});
test('private delivery failure never leaks a review or makes an edit',async()=>{
  const f=fixture();f.fail=true;
  const result=await (await f.dm('<@UNORA> mark billable',mention)).propose(all);
  assert.match(result,/DM me/);
  assert.doesNotMatch(result,/Learn|Confirm time/);
  assert.equal(f.writes.length,0);
});

test('time changes need no codes in DMs and still accept copied legacy commands',async()=>{
  for(const format of ['go ahead','Yes, please','old']){
    const f=fixture();
    const reply=await f.preview();
    assert.match(reply,/Should I go ahead/);
    assert.doesNotMatch(reply,/project 8|Confirm time|Entry IDs/);
    await f.confirm(format==='old'?'`'+f.code(reply)+'`':format);
    assert.equal(f.writes.length,2);
  }
  const f=fixture();
  await f.preview();
  f.last.text='Should I schedule the meeting?';
  await f.confirm('yes');
  assert.equal(f.writes.length,0);
});

const move={source_project_id:8,target_project_id:9,person_id:20,dates:['2026-12-09','2026-12-10']};
const moveRequest='<https://example.teamwork.com/app/projects/8/time|source> Move Taylor’s time for Dec 9 and 10 to Opportunity';
function moving(options){
  const f=fixture(options);
  f.logs.forEach((row,i)=>Object.assign(row,{taskId:12,timeLogged:'2026-12-'+['09','10','11'][i]+'T01:00:00Z',userId:20}));
  f.logs.push({...f.logs[1],id:4,userId:10});
  f.move=async(a={},text=moveRequest,o={})=>(await f.dm(text,o)).propose({...move,...a},'teamwork_preview_time_move');
  return f;
}
test('project links on a new request prevent unrelated billing or move reviews',async()=>{
  const f=moving();
  const text=moveRequest.replace('/8/','/99/');
  assert.match(await (await f.dm(text)).propose(all),/don’t match/);
  assert.match(await f.move({},text),/don’t match/);
  assert.equal(f.writes.length,0);
});
test('time transfer selects local days and person across pages, preserving billable and non-billable entries',async()=>{
  const f=moving();
  const review=await f.move();
  assert.match(review,/2 time entries.*Taylor Test.*Learn.*Opportunity/);
  assert.match(review,/12-09 \(20 min\), 2026-12-10 \(20 min\)/);
  assert.match(review,/original task links/);
  assert.doesNotMatch(review,/private|costRate/);
  assert.equal(f.writes.length,0);
  assert.match(await f.confirm('yes'),/verified 2 of 2/);
  assert.deepEqual(f.writes,[2,3].map(id=>({method:'patch',url:'/projects/api/v3/time/'+id+'.json',body:{timelog:{projectId:9,taskId:0}}})));
  await f.confirm('yes');
  assert.equal(f.writes.length,2);
});
test('time move requires precise scope and rejects missing access, partial pages, invalid days or widened selection',async()=>{
  const f=moving();
  for(const a of [{mine:true},{person_id:null},{target_project_id:8},{target_project_id:0},{dates:[]},{dates:['2026-02-29']},
    {dates:undefined},{all_dates:true},{end_date:'2026-12-09'},{scope:'project'},{dates:undefined,entry_ids:[4]}])
    assert.equal(f.code(await f.move(a)),undefined);
  for(const patch of [{partial:true},{admin:false},{destination:{canAccess:false}},{destination:{projectAdministrator:false}},{id:null}]){
    const g=Object.assign(moving(),patch);
    assert.equal(g.code(await g.move()),undefined);
  }
  assert.equal(f.writes.length,0);
});
test('own time supports dates, explicit selection, all dates and a range without project admin',async()=>{
  for(const sel of [{dates:move.dates},{entry_ids:[4]},{all_dates:true},{start_date:'2026-12-09',end_date:'2026-12-09'}]){
    const f=moving(); f.admin=false;
    assert.match(await f.move({person_id:undefined,mine:true,dates:undefined,...sel}),/1 time entry/);
    assert.match(await f.confirm('go ahead'),/verified 1 of 1/);
    assert.equal(f.writes[0].url,'/projects/api/v3/time/4.json');
  }
});
test('time transfers revalidate the target, owner and exact records after the private review',async()=>{
  for(const patch of [{destination:{addTime:false}},{destination:{projectAdministrator:false}},{admin:false},{id:11},{time:600001},{needsTask:true}]){
    const f=moving();
    await f.move();
    Object.assign(f,patch);
    await f.confirm('yes');
    assert.equal(f.writes.length,0);
  }
  const f=moving();
  f.logs[1].projectBillingInvoiceId=3;
  assert.match(await f.move(),/1 protected/);
  f.logs[2].updatedAt='2';
  assert.match(await f.confirm('yes'),/skipped 1/);
  assert.equal(f.writes.length,0);
});
test('time move can target a verified task, never a private, mismatched or missing one',async()=>{
  const f=moving(); f.needsTask=true;
  assert.match(await f.move(),/requires a task/);
  for(const patch of [{task:{isPrivate:true}},{task:{isPrivate:1}},{task:{isPrivate:null}},
    {task:{tasklist:{id:51,meta:{projectId:8}}}},{task:{},list:{isPrivate:true}},{list:{status:'closed'}}]){
    Object.assign(f,patch);
    assert.equal(f.code(await f.move({target_task_id:44})),undefined);
  }
  f.list={};
  f.task={isPrivate:0};
  assert.match(await f.move({target_task_id:44}),/on task Intake/);
  assert.match(await f.confirm('yes'),/verified 2 of 2/);
  assert.equal(f.writes[0].body.timelog.taskId,44);
});
test('moves report partial failures, approval blocks, changed billing and uncertain responses without retry',async()=>{
  for(const [patch,result] of [[{timeout:true},/verified 2 of 2/],[{ignore:2},/verified 1 of 2/],
    [{conflict:true},/blocked 2.*timesheet approver.*fresh preview/],[{after:{isBillable:false,billable:false}},/couldn’t verify 1/],[{after:{taskId:12}},/couldn’t verify 2/]]){
    const f=Object.assign(moving(),patch);
    await f.move();
    assert.match(await f.confirm('yes'),result);
    assert.equal(f.writes.length,2);
  }
});
test('a time move never consumes another conversation’s yes or a superseded review',async()=>{
  const f=moving();
  const old=f.code(await f.move());
  await f.preview();
  await f.confirm(old);
  await f.move();
  f.last.text='Different question?';
  await f.confirm('yes');
  assert.equal(f.writes.length,0);
});
test('channel transfer details stay private and only the original requester can confirm',async()=>{
  const f=moving();
  const reply=await f.move({},'<@UNORA> '+moveRequest,mention);
  assert.doesNotMatch(reply,/Learn|Taylor|Opportunity/);
  const notice=f.notices[0];
  assert.match(notice.text,/Taylor/);
  const payload={actions:[{...notice.blocks[1].elements[0],action_ts:'1783960201.2100'}],channel:{id:'C1'},team:{id:'T1'},user:{id:'U2'}};
  await f.button(payload);
  assert.equal(f.writes.length,0);
  payload.user.id='U1';
  await Promise.all([f.button(payload),f.button(payload)]);
  assert.equal(f.writes.length,2);
  assert.equal(f.posts.length,1);
  assert.doesNotMatch(f.posts[0],/Learn|Taylor|Opportunity/);
});
test('sensitive project names fall back to a verified project reference',async()=>{
  const f=moving({financial:s=>s.includes('Learn')});
  const reply=await f.move();
  assert.doesNotMatch(reply,/Learn/);
  assert.match(reply,/project 8/);
});
