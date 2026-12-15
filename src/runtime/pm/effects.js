'use strict';
const {keyFor}=require('../collaboration-store');
const {createVerifiedTaskTool}=require('../../integrations/teamwork-task-request');
const {updateTeamworkTask}=require('../../integrations/teamwork-task-update');
const {getDatePartsInTz}=require('../../lib/scheduling');
const {sharedTask}=require('../../integrations/teamwork-visibility');
const {hash,check,id,yes}=require('./teamwork');
const {DAY}=require('./planning');
const {projectMember}=require('../../surfaces/meeting/spoken-task-draft');
const {kinds}=require('./delivery');
const messages=['nudge','status','escalate','checkin'];
const decisions=['scope','budget','client'];
const delegated=['nudge','status','escalate','annotate','create'];
function authority(config,a) {
  if(config.mode==='shadow')return 'shadow';
  if(kinds.includes(a.kind))return config.mode==='acting'&&config.delivery?.worker===a.person?'automatic':'shadow';
  if(config.mode!=='acting'||!config.allow.includes(a.kind)||!delegated.includes(a.kind))return 'approval';
  if(a.kind==='status'&&!config.channel)return 'approval';
  if(a.kind==='create'&&(!config.lists.includes(a.list)||a.person!==config.nora||a.minutes>config.maxMinutes))
    return 'approval';
  return 'automatic';
}
function bind(c,a,fingerprint,privateOnly=false) {
  const scope=privateOnly?'private':'shared';
  const key=hash([c.project,scope,fingerprint,a,c]).slice(0,20);
  const subject=hash([c.project,a.kind,a.task,a.person,a.list,a.title,a.due,scope]);
  return {...a,key,subject,scope,fingerprint,authority:authority(c,a)};
}
function hours(now,tz) {
  const {weekday,hour}=getDatePartsInTz(new Date(now),tz||'America/Chicago');
  return !['saturday','sunday'].includes(weekday)&&hour>=9&&hour<17;
}
function allowedNow(row,a,now) {
  if(row.config.mode==='shadow'||a.authority==='shadow'||a.state!=='approved'&&a.authority!=='automatic')return false;
  if(a.state&&a.state!=='approved')return false;
  const prior=row.receipts||[];
  if(prior.some(r=>r.key===a.key || r.subject===a.subject && (r.status==='uncertain'||now-r.at<DAY)))return false;
  if(!hours(now,row.config.timezone))return false;
  if(row.config.delivery?.daysOff.includes(new Date(now).toLocaleDateString('sv-SE',{timeZone:row.config.timezone})))return false;
  if(a.kind==='session'&&prior.some(v=>v.kind==='session'&&now-v.at<7*DAY))return false;
  const recent=prior.filter(r=>now-r.at<DAY && r.status!=='declined');
  if(messages.includes(a.kind)){
    const destination=p=>p===row.config.person?row.config.sponsor:p;
    const target=destination(a.kind==='status'&&row.config.channel||a.person||row.config.sponsor);
    return !recent.some(r=>destination(r.recipient)===target&&messages.includes(r.kind));
  }
  return recent.filter(r=>!messages.includes(r.kind)).length<row.config.maxWrites;
}

async function recipient(c,a,{db,access,slack,botId,store,twGet},snapshot,now) {
  if(a.kind==='status'&&c.channel){
    const b=await require('./context').room(c,{slack,botId});
    if(!b.is_private)check(a.aggregate,'channel_scope');
    else {
      const users=await access.slackAudience({user:c.sponsor,team:c.team,channel:c.channel,direct:false},botId());
      check(users.length&&users.includes(c.sponsor),'channel_scope');
      const members=await access.verifiedStaff(users,c.team);
      check(members?.length===users.length && members.every(m=>snapshot.base.people.some(p=>p.id===id(m.person)&&p.staff)),'channel_scope');
    }
    return c.channel;
  }
  let user=c.sponsor,person=c.person;
  if(a.kind==='nudge') {
    const directory=await db.getState('agency-staff-directory');
    const matches=Object.keys(directory?.ids||{}).filter(uid=>String(directory.ids[uid].person)===a.person);
    check(matches.length<=1&&directory?.workspace===c.team,'recipient');
    user=matches[0];person=a.person;
    if(!user){
      const people=await require('../../integrations/staff-directory').staffDirectory(twGet);
      const member=[...people.values()].filter(v=>id(v)===person);
      check(member.length===1,'recipient');
      user=(await slack('users.lookupByEmail',{email:member[0].email},'get')).user?.id;
      check(user,'recipient');
    }
  }
  const member=(await access.verifiedStaff([user],c.team))?.[0];
  check(id(member?.person)===person&&snapshot.base.people.some(p=>p.id===person&&p.staff),'recipient');
  const prefs=await store.read(keyFor('preferences',c.team+'/'+user));
  const profile=(await slack('users.info',{user},'get')).user;
  check(profile?.id===user && prefs?.initiative!=='minimal' && hours(now,profile.tz||c.timezone),'quiet');
  const dm=await slack('conversations.open',{users:user});
  check(/^D[A-Z0-9]+$/.test(dm.channel?.id),'recipient');
  return dm.channel.id;
}
async function execute({a,c,snapshot,client,deps,signal,now,before}) {
  if(kinds.includes(a.kind))return require('./operations').perform({a,c,snapshot,client,deps,signal,now,before,recipient});
  const {get,send}=client;
  const {base,permissions,raw}=snapshot;
  const request={signal};
  const task=base.tasks.find(t=>t.id===a.task&&!t.done);
  check(!a.task||task||a.scope==='private'&&a.kind==='escalate','target');
  check(!deps.financial([a.text,a.title,a.reason].join(' ')),'restricted');
  if(decisions.includes(a.kind)) {
    check(a.state==='approved','approval_required');
    return {status:'acknowledged'};
  }
  if(messages.includes(a.kind)) {
    check(a.scope==='shared'||a.kind==='escalate','private_scope');
    if(a.kind==='nudge')check(a.person!==c.nora&&task?.owners.length===1&&task.owners[0]===a.person,'target');
    const channel=await recipient(c,a,deps,snapshot,now);
    if(a.aggregate)check(!task&&a.text===progress(snapshot.base),'changed');
    const text=a.text+(task?'\n'+new URL('/app/tasks/'+task.id,process.env.TEAMWORK_BASE_URL).href:'');
    check(!deps.financial(text),'restricted');
    await before(async()=>check(channel===await recipient(c,a,deps,snapshot,deps.now?.()??Date.now()),'recipient'));
    const result=await deps.slack('chat.postMessage',{channel,text,unfurl_links:false,unfurl_media:false,parse:'none'});
    check(result.ok&&result.ts&&result.channel===channel,'unconfirmed');
    return {status:'verified',receipt:result.ts};
  }
  check(a.scope==='shared','private_scope');
  if(a.person)check(await projectMember(path=>get(path,request),c.project,a.person),'membership');
  const write=async(...args)=>{await before();return send(...args);};
  if(a.kind==='create') {
    check(yes(permissions['add-tasks']) && base.lists.some(l=>l.id===a.list),'list');
    const result=await createVerifiedTaskTool({get,send:write}).execute({
      project_id:c.project,tasklist_id:a.list,name:a.title,start_date:a.start,due_date:a.due,
      estimate_minutes:a.minutes,assignee_ids:[a.person],description:a.text
    },request);
    check(result.verified,'unconfirmed');
    return {status:'verified',receipt:String(result.task_id)};
  }
  check(task && yes(permissions['edit-all-tasks']),'edit');
  const path='/projects/api/v3/tasks/'+task.id+'.json';
  const live=await get(path+'?include=tasklists',request);
  check(id(live.task)===task.id&&sharedTask(live.task,live.included?.tasklists,c.project)&&
    live.task.updatedAt===raw.get(task.id)?.updatedAt&&!live.task.completedAt&&live.task.userPermissions?.canEdit!==false,'changed');
  if(a.kind==='annotate') {
    const old=live.task.description||'';
    check(typeof old==='string'&&old.length<9000&&!old.includes(a.text)&&!deps.financial(old)&&!/[<>]/.test(old),'description');
    const next=(old?old+'\n\n':'')+a.text;
    await write('patch',path,{task:{description:next}},request);
    const after=(await get(path,request)).task;
    check(id(after)===task.id&&after.description===next,'unconfirmed');
    return {status:'verified',receipt:task.id};
  }
  check(a.state==='approved'&&['move_date','reassign'].includes(a.kind),'approval_required');
  const result=await updateTeamworkTask({get,send:write})({task_id:task.id,
    ...(a.kind==='move_date'?{due_date:a.due}:{assignee_ids:[a.person]})},request);
  check(result.verified,'unconfirmed');
  return {status:'verified',receipt:task.id};
}
function progress(data){
  const {counts:n}=require('./planning').inventory(data,Date.now());
  return 'Quick check on the shared Teamwork lists for '+data.today+'. '+n.open+' open, '+n.dueToday+' due today and '+n.late+' past due. If something is blocked, you can DM me.';
}
module.exports={progress,authority,bind,allowedNow,hours,execute,delegated,decisions,messages};
