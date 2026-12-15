'use strict';
const axios=require('axios');
const {createHash}=require('node:crypto');
const {teamworkPages}=require('../brain/agency-directory');
const {projectMember}=require('../../surfaces/meeting/spoken-task-draft');
const {sharedTask,locked}=require('../../integrations/teamwork-visibility');
const {validId}=require('../../integrations/teamwork-task-request');
const {agencyCalendar}=require('../../lib/scheduling');

// PostgreSQL jsonb may reorder fields between the proposal and its approval.
const hash=x=>createHash('sha256').update(JSON.stringify(x,(_,v)=>
  v&&typeof v==='object'&&!Array.isArray(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v)).digest('hex');
function check(ok,code){if(!ok)throw Object.assign(new Error(code),{pm:code});}
const yes=x=>[1,'1',true,'true'].includes(x);
const id=x=>String(x?.id??x??'');
function api(key=process.env.NORA_PM_TEAMWORK_API_KEY,base=process.env.TEAMWORK_BASE_URL,http=axios) {
  // Never inherit a human credential or forward the PM credential across a redirect.
  check(key && key!==process.env.TEAMWORK_API_KEY,'identity_missing');
  const site=new URL(base);
  check(site.protocol==='https:' && site.hostname.endsWith('.teamwork.com') && !site.username && !site.password,'tenant');
  async function call(method,path,data,{signal}={}) {
    const url=new URL(path,site);
    check(url.origin===site.origin && !url.username && !url.password,'tenant');
    return (await http({url:url.href,method,auth:{username:key,password:''},data,signal,maxRedirects:0,timeout:10000})).data;
  }
  return {get:(p,r)=>call('get',p,undefined,r),send:call};
}
async function identify(get,nora,signal) {
  const {person}=await get('/me.json?includeAuth=false',{signal});
  check(validId(nora)&&id(person)===nora&&!yes(person.deleted),'identity_mismatch');
}
async function owner(get,c,signal,{preview=false}={}) {
  await identify(get,c.nora,signal);
  const [detail,nora,sponsor]=await Promise.all([
    get('/projects/api/v3/projects/'+c.project+'.json',{signal}),
    ...[c.nora,c.person].map(person=>projectMember(path=>get(path,{signal}),c.project,person))
  ]);
  const p=detail.project;
  check(id(p)===c.project && p.status==='active' && !p.deletedAt,'inactive');
  if(!preview)check(id(p.projectOwner)===c.nora,'transferred');
  check(nora && sponsor && yes(nora.permissions?.['view-tasks-and-milestones']),'membership');
  return {p,permissions:nora.permissions};
}
const flat=(s,n=220)=>String(s||'').replace(/\s+/g,' ').trim().slice(0,n);
const label=(p,n=120)=>flat(p,n).replace(/[<>@]/g,'');
const date=s=>s?s.slice(0,10):null;
const listProject=l=>id(l?.projectId??l?.project);
function belongs(t,l,project) {
  return l && !l.deletedAt && !t.deletedAt && listProject(l)===project &&
    [t.tasklistId,t.tasklist?.id].every(v=>v==null||id(v)===id(l)) &&
    [l.project?.id,t.projectId,t.project?.id,t.tasklist?.meta?.projectId].every(v=>v==null||id(v)===project);
}
async function snapshot({get,sponsorGet,c,signal,now,financial,preview=false}) {
  const {p,permissions}=await owner(get,c,signal,{preview});
  const path='/projects/api/v3/';
  const pages=(name,more='',read=get)=>teamworkPages(read,path+name+'.json?projectIds='+c.project+more,name,signal).then(d=>d.rows);
  const [lists,tasks,milestones,comments,members]=await Promise.all([
    pages('tasklists'),pages('tasks','&includeCompletedTasks=true&include=tasklists,predecessors'),
    pages('milestones','&includeCompleted=true'),pages('comments'),
    get('/projects/'+c.project+'/people.json?pageSize=250',{signal}).then(d=>d.people)
  ]);
  check(Array.isArray(members)&&members.length<250,'roster_incomplete');
  const today=agencyCalendar(new Date(now)).today;
  const people=members.filter(m=>validId(m.id)&&!yes(m.deleted)&&!yes(m.permissions?.['is-observing']))
    .map(m=>({id:id(m),name:label(m['full-name']),staff:yes(m['in-owner-company'])&&!yes(m.isClientUser)}));
  const directory=Object.fromEntries(lists.filter(l=>validId(l.id)&&listProject(l)===c.project&&!l.deletedAt).map(l=>[id(l),l]));
  // Separate evidence for sponsor-only lists. Both accounts must still see
  // the same private list and task on this pass; no ACL inference from admin status.
  const privateTasks=new Set(),privateComments=new Map();
  if(c.privateLists.length){
    check(sponsorGet,'private_scope');
    await identify(sponsorGet,c.person,signal);
    const [other,rows,notes]=await Promise.all([pages('tasklists','',sponsorGet),pages('tasks','&includeCompletedTasks=true',sponsorGet),
      c.delivery?pages('comments','',sponsorGet):[]]);
    for(const note of notes)if(id(note.projectId)===c.project&&!yes(note.deleted)&&note.objectType==='task')
      privateComments.set(id(note),note);
    for(const key of c.privateLists) {
      const l=other.find(l=>id(l)===key);
      check(yes(directory[key]?.isPrivate)&&yes(l?.isPrivate)&&listProject(l)===c.project,'private_scope');
      for(const t of rows)if(id(t.tasklistId??t.tasklist)===key&&belongs(t,l,c.project))privateTasks.add(key+'/'+id(t));
    }
  }
  const clean=(v,n)=>financial(String(v||''))?'':label(v,n);
  const base={today,project:{id:c.project,name:clean(p.name),start:date(p.startAt),end:date(p.endAt),
    objective:clean(p.description,800),status:p.status},people,lists:[],tasks:[],comments:[],milestones:[]};
  const restricted={lists:[],tasks:[],comments:[],milestones:[]};
  const lanes=new Map(),raw=new Map();
  for(const l of Object.values(directory)) {
    const lane=!locked(l)?base:c.privateLists.includes(id(l))?restricted:null;
    if(lane)lane.lists.push({id:id(l),name:clean(l.name),milestone:id(l.milestoneId||l.milestone)});
  }
  for(const t of tasks) {
    const k=id(t.tasklistId??t.tasklist),l=directory[k];
    if(!validId(t.id)||!belongs(t,l,c.project)||t.isArchived)continue;
    const lane=sharedTask(t,directory,c.project)?base:privateTasks.has(k+'/'+id(t))?restricted:null;
    if(!lane)continue;
    if(lane===restricted)check(c.privateLists.includes(k),'private_scope');
    check(!lanes.has(id(t)),'unstable_pages');
    lanes.set(id(t),lane);
    raw.set(id(t),t);
    lane.tasks.push({id:id(t),list:k,title:clean(t.name,180),description:clean(t.description,320),
      done:!!t.completedAt||t.status==='completed',completed:date(t.completedAt),status:t.status,
      priority:t.priority,progress:t.progress,due:date(t.dueDate),start:date(t.startDate),minutes:t.estimateMinutes,
      owners:(t.assignees||[]).filter(a=>a.type==='users'||a.type==='user').map(id),parent:id(t.parentTask),
      nonUserOwners:(t.assignees||[]).some(a=>!['users','user'].includes(a.type)),
      completedAt:t.completedAt||null,predecessors:(t.predecessorIds||t.predecessors||[]).map(id),changed:t.updatedAt});
  }
  for(const [key,lane] of lanes) {
    const t=raw.get(key);
    if(t.tasklist?.meta?.projectId!=null)check(id(t.tasklist.meta.projectId)===c.project,'scope');
  }
  for(const lane of [base,restricted])for(const task of lane.tasks) {
    const visible=key=>lanes.has(key)&&(lane===restricted||lanes.get(key)===lane);
    if(!visible(task.parent))task.parent='';
    if(task.predecessors.some(k=>!visible(k)))task.hiddenDependency=true;
    task.predecessors=task.predecessors.filter(visible);
  }
  for(const m of milestones) {
    if(id(m.projectId??m.project)!==c.project||locked(m)||m.deletedAt)continue;
    base.milestones.push({id:id(m),title:clean(m.name),due:date(m.deadline),done:!!(m.completedOn||m.completedAt||m.completed)});
  }
  for(const a of comments) {
    const task=id(a.objectId),lane=lanes.get(task);
    if(!lane||id(a.projectId)!==c.project||a.objectType!=='task'||yes(a.deleted))continue;
    if(lane===restricted&&c.delivery){
      const other=privateComments.get(id(a));
      if(!other||id(other.objectId)!==task||other.body!==a.body||other.postedByUserId!==a.postedByUserId)continue;
    }else if(locked(a)||Number(a.lockdownID)>0)continue;
    const text=clean(a.body,550);
    if(text||lane===restricted&&c.delivery)lane.comments.push({id:id(a),task,author:id(a.postedByUserId),text,
      ...((!text||flat(a.body,551).length>550)&&{incomplete:true}),at:a.dateLastEdited||a.postedDateTime});
  }
  await require('./workflow').resolveStages({get,signal,raw,lanes:[base,restricted],clean});
  for(const lane of [base,restricted])for(const rows of Object.values(lane))if(Array.isArray(rows))rows.sort((a,b)=>Number(a.id)-Number(b.id));
  return {base,restricted,permissions,raw,owner:id(p.projectOwner),fingerprint:hash([base,restricted])};
}
module.exports={api,identify,owner,snapshot,hash,check,id,yes,label,date};
