'use strict';
const {check,id,yes}=require('./teamwork');
const {sharedTask}=require('../../integrations/teamwork-visibility');
const {taskRepeats,updateTeamworkTask,setTaskCompletion}=require('../../integrations/teamwork-task-update');
const {projectMember}=require('../../surfaces/meeting/spoken-task-draft');
const {kinds}=require('./delivery');
const {book}=require('./sessions');

function eligible(a,c,snap){
  const d=c.delivery;
  check(d&&a.person===d.worker&&a.person===c.person&&kinds.includes(a.kind)&&a.scope==='private','delegation');
  const lane=a.privateTask?snap.restricted:snap.base;
  const t=lane.tasks.find(t=>t.id===a.task);
  check(t&&(a.privateTask?d.qaLists:d.workLists).includes(t.list)&&!t.nonUserOwners,'delivery_scope');
  const owned=t.owners.length===1&&t.owners[0]===c.person;
  check(a.kind==='allocate'?!t.owners.length:owned,'owner_changed');
  check(t.done===(a.kind==='qa_return'),'completion_changed');
  if(a.kind==='qa_pass'||a.kind==='qa_return'){
    const latest=lane.comments.filter(v=>v.task===t.id).sort((x,y)=>Date.parse(y.at)-Date.parse(x.at))[0];
    check(a.privateTask&&latest?.id===a.comment&&latest.author===c.person,'qa_evidence');
  }
  if(a.kind==='allocate'||a.kind==='reschedule'){
    check(!t.hiddenDependency&&t.predecessors.every(k=>snap.raw.get(k)?.completedAt),'dependency');
    if(a.due)check(t.minutes>0&&a.due>=snap.base.today&&a.due<=snap.base.project.end&&(!t.start||a.due>=t.start),'invalid_date');
    if(a.kind==='reschedule')check(a.due&&a.due!==t.due,'invalid_date');
    else check(!a.due||!t.due,'existing_commitment');
  }
  return t;
}
async function perform({a,c,snapshot:snap,client,deps,signal,now,before,recipient}){
  check(c.mode==='acting'&&a.authority==='automatic','delegation');
  const t=eligible(a,c,snap);
  if(a.kind==='session')return book({a,c,deps,signal,before,now,snap});
  if(a.kind==='checkin'){
    const channel=await recipient(c,a,deps,snap,now);
    const text=a.text+'\n'+new URL('/app/tasks/'+t.id,process.env.TEAMWORK_BASE_URL).href;
    check(!deps.financial(text),'restricted');
    await before(async()=>check(channel===await recipient(c,a,deps,snap,deps.now?.()??Date.now()),'recipient'));
    const reply=await deps.slack('chat.postMessage',{channel,text,parse:'none',unfurl_links:false,unfurl_media:false});
    check(reply.ok&&reply.ts&&reply.channel===channel,'unconfirmed');
    return {status:'verified',receipt:reply.ts};
  }
  const {get,send}=client,request={signal};
  const member=await projectMember(path=>get(path,request),c.project,c.person);
  check(yes(member?.permissions?.['can-be-assigned-to-tasks-and-milestones'])&&yes(snap.permissions['edit-all-tasks']),'membership');
  const path='/projects/api/v3/tasks/'+t.id+'.json?include=tasklists';
  const raw=snap.raw.get(t.id);
  async function inspect(){
    const {task,included}=await get(path,request);
    const lists=included?.tasklists,list=lists?.[t.list];
    check(id(task)===t.id&&id(task.tasklistId)===t.list&&id(list?.projectId??list?.project)===c.project&&
      !list.deletedAt&&!task.deletedAt&&!task.isArchived&&taskRepeats(task)===false,'target_changed');
    // Do not turn an assignment into a new privacy grant. The sponsor must
    // already see the same inherited private list through their own account.
    if(a.privateTask)check(list.isPrivate&&task.isPrivate&&id(list.lockdown)&&id(list.lockdown)===id(task.lockdown)&&
      id(task.lockdown)===id(raw.lockdown),'private_scope');
    else check(sharedTask(task,lists,c.project),'private_scope');
    return task;
  }
  const initial=await inspect();
  check(initial.updatedAt&&initial.updatedAt===raw.updatedAt&&initial.userPermissions?.canEdit===true,'target_changed');
  const complete=a.kind==='qa_pass'||a.kind==='qa_return';
  if(complete)check(initial.userPermissions[a.kind==='qa_pass'?'canComplete':'canReopen']===true,'edit');
  const write=async(...args)=>{
    await before(async()=>check((await inspect()).updatedAt===initial.updatedAt,'target_changed'));
    return send(...args);
  };
  const result=complete?await setTaskCompletion({get,send:write},a.kind==='qa_pass')({task_id:t.id},request):
    await updateTeamworkTask({get,send:write})({task_id:t.id,...(a.kind==='allocate'&&{assignee_ids:[c.person]}),
      ...(a.due&&{due_date:a.due})},request);
  check(result.verified,'unconfirmed');
  const after=await inspect();
  check(after.assignees?.length===1&&id(after.assignees[0])===c.person&&
    (after.dueDate?.slice(0,10)||null)===(a.due||t.due)&&!!after.completedAt===(a.kind==='qa_pass'),'unconfirmed');
  return {status:'verified',receipt:t.id};
}
module.exports={eligible,perform};
