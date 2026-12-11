'use strict';
const {signedActor}=require('../../../surfaces/slack/drive-pdfs');
const {projectMember}=require('../../../surfaces/meeting/spoken-task-draft');
const {sharedTask}=require('../../../integrations/teamwork-visibility');
const {enabled}=require('./policy');

function date(value) {
  const day=value?.slice?.(0,10);
  if (/^\d{4}-\d\d-\d\d$/.test(day) && Number.isFinite(Date.parse(day)) && new Date(day).toISOString().slice(0,10)===day) return day;
}

// Only inspect direct predecessors of a verified write in the requester's DM.
// An unavailable optional read must never obscure a receipt or cause a retry.
async function deadlineNote({source,text,access,get,results,decision,history,timeout=1800}) {
  if (!enabled() || !decision.optional || results.size!==1) return '';
  const {result:r}=results.values().next().value;
  const event=source?.source_snapshot?.event;
  const actor=event && signedActor({...event,text},source);
  if (!actor || !r?.verified || !date(r.due_date) || !/^\d+$/.test(r.task_id))return '';
  const [team,user]=actor.split('/');
  const signal=AbortSignal.timeout(timeout);
  const read=path=>get(path,{signal,timeoutMs:timeout});
  const task=id=>read('/projects/api/v3/tasks/'+id+'.json?include=tasklists');
  async function check() {
    const staff=(await access.verifiedStaff([user],team))?.[0];
    if (!staff || signal.aborted) return '';
    const {task:current,included}=await task(r.task_id);
    const project=current?.projectId || current?.tasklist?.meta?.projectId || included?.tasklists?.[current?.tasklistId || current?.tasklist?.id]?.projectId;
    if (!/^\d+$/.test(project) || String(current?.id)!==String(r.task_id) || !sharedTask(current,included?.tasklists,project)
      || !['new','active','reopened'].includes(current.status) || date(current.dueDate)!==date(r.due_date)
      || !await projectMember(read,project,staff.person.id)) return '';
    const {predecessors=[]}=await read('/tasks/'+r.task_id+'/predecessors.json');
    const relevant=predecessors.filter(p=>p.predecessorMust==='complete' && ['start','complete'].includes(p.dependentCant)
      && /^\d+$/.test(p.id) && String(p.projectId)===String(project)).slice(0,3);
    const conflicts=await Promise.all(relevant.map(async p=>{
      const {task:before,included}=await task(p.id);
      if (String(before?.id)!==String(p.id) || !sharedTask(before,included?.tasklists,project)
        || !['new','active','reopened'].includes(before.status) || before.completedAt) return;
      const start=p.dependentCant==='start';
      const boundary=date(start ? current.startDate : current.dueDate);
      const due=date(before.dueDate);
      if (due && boundary && due>boundary) return 'One thing to watch: a prerequisite is due '+due+', after this task’s '+(start?'start':'due')+' date. The dates may need a second look.';
    }));
    const line=conflicts.find(Boolean);
    if (!line || history.slice(-8).some(m=>m.role==='assistant' && m.content?.includes(line))
      || !await projectMember(read,project,staff.person.id) || !await access.staff([user],team) || signal.aborted) return '';
    return '\n'+line;
  }
  return Promise.race([check().catch(()=>''),new Promise(resolve=>signal.addEventListener('abort',()=>resolve(''),{once:true}))]);
}
module.exports={deadlineNote};
