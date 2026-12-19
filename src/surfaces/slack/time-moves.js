'use strict';

// Only the signed time review owns confirmations. This tool can select records, never mutate them.
const id = {type:'integer',minimum:1};
const day = {type:'string',description:'YYYY-MM-DD in the time owner’s local calendar'};
const definition = {
  name:'teamwork_preview_time_move',
  description:'Review moving existing Teamwork time entries between projects. Resolve both projects and the person using current links, teamwork_find_projects and teamwork_list_people. A unique close match can be proposed for review. Ask when ambiguous. Use person_id for a named teammate or mine:true for the requester. Supply exactly one selection: dates (including nonconsecutive dates), an inclusive start_date and end_date, specific entry_ids, or all_dates:true only if explicitly requested. Never broaden filters or substitute another task. The destination is project-level unless target_task_id was requested. The server finds the logs and handles private confirmation.',
  input_schema:{type:'object',additionalProperties:false,required:['source_project_id','target_project_id'],properties:{
    source_project_id:id,target_project_id:id,person_id:id,mine:{type:'boolean'},target_task_id:id,
    dates:{type:'array',items:day,minItems:1,maxItems:100},start_date:day,end_date:day,
    entry_ids:{type:'array',items:id,minItems:1,maxItems:100},all_dates:{type:'boolean'}
  }}
};
const positive=n=>Number.isSafeInteger(n)&&n>0;
const validDay=s=>typeof s==='string'&&/^\d{4}-\d\d-\d\d$/.test(s)&&Number.isFinite(Date.parse(s))&&new Date(s).toISOString().startsWith(s);
const validList=(a,check)=>Array.isArray(a)&&a.length>0&&a.length<=100&&a.every(check)&&new Set(a).size===a.length;
const changed='The entries or access changed since the review. I didn’t move anything. Please ask for a fresh review.';
const invalid='Which person, dates and two projects should I use? I can review one person’s entries at a time.';
function valid(a) {
  return Object.keys(a).every(k=>Object.hasOwn(definition.input_schema.properties,k)) &&
    positive(a.source_project_id)&&positive(a.target_project_id)&&a.source_project_id!==a.target_project_id&&
    (a.target_task_id===undefined||positive(a.target_task_id))&&
    (a.mine===true?a.person_id===undefined:positive(a.person_id)&&(a.mine===undefined||a.mine===false))&&
    [a.dates,a.start_date,a.entry_ids,a.all_dates].filter(v=>v!==undefined).length===1&&
    (a.dates===undefined||validList(a.dates,validDay))&&(a.entry_ids===undefined||validList(a.entry_ids,positive))&&
    (a.all_dates===undefined||a.all_dates===true)&&
    (a.start_date===undefined?a.end_date===undefined:validDay(a.start_date)&&validDay(a.end_date)&&a.start_date<=a.end_date);
}

function timeMoves({get,send,authorize,list,editable,stamp,financial}) {
  function label(value,ref) {
    const s=String(value||'').replace(/[<>@*_~`\r\n]/g,' ').replace(/\u2014/g,'-').trim();
    const safe=ref?s.replace(new RegExp(' - '+ref+'$'),''):s;
    const shown=ref?safe.slice(0,110)+' ('+ref+')':safe.slice(0,110);
    if(safe&&!financial(s)&&!financial(shown))return shown;
    if(ref)return 'project '+ref;
    throw Error('Cannot safely display review');
  }
  async function scope(ctx,a) {
    const {source_project_id:from,target_project_id:to,target_task_id:task}=a;
    const [src,dst]=await Promise.all([authorize(ctx,from,'entries'),authorize(ctx,to,'entries')]);
    const owner=a.mine?src.id:a.person_id;
    if(src.id!==dst.id||owner!==src.id&&!(src.admin&&dst.admin))throw Error('Insufficient access');
    const [{project:s},{project:d},{person:u,included}]=await Promise.all([
      get(src.base+'.json'),get(dst.base+'.json'),get(dst.base+'/people/'+owner+'.json?include=permissions')
    ]);
    const permissions=included?.projectPermissions?.[owner];
    if(s?.id!==from||d?.id!==to||s.status!=='active'||d.status!=='active'||u?.id!==owner||
      !permissions?.active||permissions.canAccess!==true||permissions.addTime!==true||permissions.isArchived!==false)
      throw Error('Destination unavailable');
    const target=label(d.name,to);
    if(!task&&d.timelogRequiresTask!==false)return {error:target+' requires a task. Which destination task should receive the time?'};
    let suffix='at project level';
    if(task){
      const {task:t}=await get('/projects/api/v3/tasks/'+task+'.json');
      if(t?.id!==task||!positive(t.tasklist?.id)||t.tasklist.meta?.projectId!==to||t.status!=='new'||
        ![0,false].includes(t.isPrivate)||t.lockdown||t.isArchived||t.deletedAt)
        return {error:'Please choose an open, accessible task on the destination project.'};
      const {tasklist:l}=await get('/projects/api/v3/tasklists/'+t.tasklist.id+'.json');
      if(l?.id!==t.tasklist.id||l.projectId!==to||l.status!=='new'||![0,false].includes(l.isPrivate)||l.lockdown)throw Error('Restricted list');
      suffix='on task '+label(t.name);
    }
    if(!u.timezone)throw Error('No timezone');
    return {base:src.base,person:src.id,owner,zone:u.timezone,who:label([u.firstName,u.lastName].join(' ')),
      source:label(s.name,from),target,suffix};
  }
  async function preview(ctx,a) {
    if(!valid(a))return invalid;
    const info=await scope(ctx,a);
    if(info.error)return info.error;
    const logs=await list(info.base,a.source_project_id);
    if(!logs)throw Error('Incomplete list');
    const date=new Intl.DateTimeFormat('sv-SE',{timeZone:info.zone,year:'numeric',month:'2-digit',day:'2-digit'});
    const rows=[];
    for(const t of logs.values()){
      if(t.userId!==info.owner)continue;
      if(!t.timeLogged)throw Error('Missing log date');
      const day=date.format(new Date(t.timeLogged));
      if(a.dates&&!a.dates.includes(day)||a.start_date&&(day<a.start_date||day>a.end_date)||a.entry_ids&&!a.entry_ids.includes(t.id))continue;
      rows.push({day,t});
    }
    if(a.entry_ids&&rows.length!==a.entry_ids.length)return 'I couldn’t match every selected entry to that person and project. Nothing changed.';
    const details=info.who+' from '+info.source+' to '+info.target+' '+info.suffix;
    if(!rows.length)return 'I found no matching time to move for '+details+'. Please check the dates and source project.';
    if(rows.length>100)return 'Please narrow the dates to at most 100 time entries per review.';
    const safe=rows.filter(({t})=>editable(t)&&positive(t.minutes));
    if(!safe.length)return 'All matching entries are protected or unverifiable. I didn’t move anything.';
    const totals=new Map();
    for(const {day,t} of safe)totals.set(day,(totals.get(day)||0)+t.minutes);
    const days=[...totals.keys()].sort();
    const missing=a.dates?.filter(day=>!totals.has(day))||[];
    const question='I found '+safe.length+' time '+(safe.length===1?'entry':'entries')+' to move for '+details+'.\n'+
      days.map(day=>day+' ('+totals.get(day)+' min)').join(', ')+' in '+info.zone+'.'+
      (missing.length?' No eligible entries on '+missing.join(', ')+'.':'')+
      (safe.length<rows.length?' Excludes '+(rows.length-safe.length)+' protected or unverifiable.':'')+
      (safe.some(({t})=>t.taskId)?' The original task links will be removed.':'')+
      ' Project tags may change. I’ll keep billability and time unchanged.\n'+
      (ctx.shared?'Confirm below to move only these entries.':'Should I move these entries?');
    if(financial(question))throw Error('Restricted review');
    if(question.length>2800)return 'Please narrow the date range so I can show every day in one review.';
    return {move:a,person:info.person,info,question,entries:safe.map(({t})=>({id:t.id,stamp:stamp(t)}))};
  }
  async function apply(ctx,plan) {
    const a=plan.move;
    if(!valid(a))return {text:changed};
    const info=await scope(ctx,a);
    if(info.error||Object.keys(info).some(k=>info[k]!==plan.info[k]))return {text:changed};
    let verified=0,skipped=0,blocked=0;
    async function change(entry) {
      const path='/projects/api/v3/time/'+entry.id+'.json';
      const {timelog:t}=await get(path);
      if(t?.id!==entry.id||t.userId!==info.owner||t.projectId!==a.source_project_id||!editable(t)||stamp(t)!==entry.stamp){
        skipped++;return;
      }
      const timelog={projectId:a.target_project_id,taskId:a.target_task_id||0};
      // An ambiguous write is read back once, never retried or recreated.
      const denied=await send('patch',path,{timelog}).then(()=>false,e=>e.response?.data?.errors?.some(x=>x.code==='TIME_APPROVAL_APPROVED'));
      const {timelog:r}=await get(path);
      if(r?.id===t.id&&r.projectId===a.target_project_id&&(r.taskId??0)===timelog.taskId&&r.userId===t.userId&&
        r.minutes===t.minutes&&r.timeLogged===t.timeLogged&&r.description===t.description&&r.deleted===false&&
        r.billable===t.billable&&r.isBillable===t.isBillable)verified++;
      else if(denied&&r?.projectId===t.projectId)blocked++;
    }
    const entries=plan.entries;
    for(let i=0;i<entries.length;i+=4)await Promise.allSettled(entries.slice(i,i+4).map(change));
    const unknown=entries.length-verified-skipped-blocked;
    return {complete:verified===entries.length,text:'I verified '+verified+' of '+entries.length+' time '+(entries.length===1?'entry':'entries')+' moved from '+info.source+' to '+info.target+' '+info.suffix+'.'+
      (skipped?' I skipped '+skipped+' that changed or became restricted.':'')+
      (blocked?' Teamwork blocked '+blocked+' in approved timesheets. Ask the timesheet approver to review those entries. If they become editable, request a fresh preview before moving them.':'')+
      (unknown?' I couldn’t verify '+unknown+'. Please check Teamwork before retrying.':'')};
  }
  return {preview,apply};
}
module.exports={definition,timeMoves};
