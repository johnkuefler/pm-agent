'use strict';
const {signedActor}=require('./drive-pdfs');
const {projectMember}=require('../meeting/spoken-task-draft');
const {sharedTask}=require('../../integrations/teamwork-visibility');
const {agencyCalendar}=require('../../lib/scheduling');

// Parse Slack's actual href, not the displayed label. Never request the supplied URL.
const links=/<(https?:\/\/[^|>\s]+)(?:\|[^>]*)?>|https?:\/\/[^\s<>|]+/gi;
function teamworkId(raw,base,resource) {
  try {
    const u=new URL(raw);
    if (u.protocol!=='https:' || u.origin!==new URL(base).origin || u.username || u.password) return;
    const match=/^\/app\/(projects|tasklists)\/([1-9]\d{0,14})(?:\/|$)/.exec(u.pathname);
    return match?.[1]===resource ? match[2] : undefined;
  } catch {return;}
}
const projectId=(raw,base=process.env.TEAMWORK_BASE_URL)=>teamworkId(raw,base,'projects');
const tasklistId=(raw,base=process.env.TEAMWORK_BASE_URL)=>teamworkId(raw,base,'tasklists');
function markLinks(text) {
  return text.replace(links,(all,href)=>projectId(href||all)?'[Teamwork project link]':
    tasklistId(href||all)?'[Teamwork task list link]':all);
}

function summary(data,id,today,financial,person) {
  const lists=new Map();
  for (const t of data.tasks) {
    if(!sharedTask(t,data.included?.tasklists,id) || t.completedAt ||
        !['active','new','reopened'].includes(t.status)) continue;
    const list=data.included.tasklists[t.tasklistId||t.tasklist.id];
    const name=list.name;
    if(!name || financial(name) || /[<>\r\n@]|https?:/i.test(name)) continue;
    const row=lists.get(name)||{list:name.slice(0,100),open:0,pastDue:0,dueToday:0,undated:0,unassigned:0,assignedToRequester:0};
    row.open++;
    const due=t.dueDate?.slice(0,10);
    if(!due)row.undated++;
    else if(due<today)row.pastDue++;
    else if(due===today)row.dueToday++;
    if(Array.isArray(t.assignees)) {
      if(!t.assignees.length)row.unassigned++;
      if(person && t.assignees.some(a=>String(a.id)===person && ['users','user'].includes(a.type)))row.assignedToRequester++;
    }
    lists.set(name,row);
  }
  const rows=[...lists.values()].sort((a,b)=>(b.pastDue+b.dueToday)-(a.pastDue+a.dueToday));
  return {today,partial:Boolean(data.meta?.page?.hasMore || data.tasks.length>=100 || rows.length>12),
    sharedOpen:rows.reduce((n,r)=>n+r.open,0),lists:rows.slice(0,12)};
}

const unavailable='I couldn’t verify access to that project in Teamwork. I haven’t changed anything.';
const clarify='Which Teamwork project should I check? A project name or link is enough.';
async function projectReview({source,text,history,decision,access,pm,get,financial,now=new Date()}) {
  const event=source?.source_snapshot?.event;
  const actor=event && signedActor({...event,text},source);
  if (!actor || event.file_ids?.length || financial(text)) return {fallback:unavailable};
  const [team,user]=actor.split('/');
  const identity=async()=>String((await access.verifiedStaff([user],team))?.[0]?.person?.id||'');
  const signal=AbortSignal.timeout(7500);
  const read=path=>get(path,{signal,timeoutMs:4000});
  const inputs=[];
  if(decision.focus!=='current') {
    for(const t of history.slice(-5,-1).reverse()) {
      if(t.role!=='user')continue;
      if(typeof t.content!=='string'||financial(t.content)||/password|passcode|secret|api key|token/i.test(t.content))break;
      inputs.unshift(t.content.slice(-500));
      if(decision.focus!=='conversation' || projectIdIn(text))break;
    }
  }
  function projectIdIn(value) {
    return [...value.matchAll(links)].map(m=>projectId(m[1]||m[0])).find(Boolean);
  }
  const urls=[...text.matchAll(links)];
  const ids=new Set(urls.map(m=>projectId(m[1]||m[0])));
  if(ids.size>1 || ids.has(undefined))return {fallback:clarify};
  const label=decision.projectLabel?.trim();
  const named=label && label.length<=100 && /[a-zA-Z]/.test(label) && !/[<>\r\n@]|https?:/i.test(label) &&
    [...inputs,text].some(q=>markLinks(q).replace(links,'').toLowerCase().includes(label.toLowerCase()));
  const fromCurrent=named && text.toLowerCase().includes(label.toLowerCase());
  const linked=projectIdIn(text) || (!fromCurrent && projectIdIn(inputs.at(-1)||''));
  if(!linked && !named)return {fallback:clarify};
  try {
    const person=await identity();
    if(!/^\d+$/.test(person))return {fallback:unavailable};
    let candidates,suggestions=false;
    if(linked)candidates=[linked];
    else {
      const found=await read('/projects/api/v3/projects.json?status=ACTIVE&pageSize=10&searchTerm='+encodeURIComponent(label));
      if(found.meta?.page?.hasMore || found.projects.length>5)return {fallback:clarify};
      candidates=found.projects.filter(p=>p.status==='active' && p.name.toLowerCase().includes(label.toLowerCase())).map(p=>String(p.id));
      if(!candidates.length) {
        const search=require('../../integrations/teamwork-project-search').createProjectSearchTool({get:read});
        const matches=await search.execute({query:label},{signal});
        candidates=matches.projects.map(p=>String(p.id));
        suggestions=true;
      }
    }
    if(!candidates.length)return {fallback:'I couldn’t match that name to an active Teamwork project. Can you send the project link?'};
    const allowed=await Promise.all(candidates.map(async id=>{
      if(!await projectMember(read,id,person).catch(error=>{
        if([403,404].includes(error.response?.status))return null;
        throw error;
      }))return;
      const {project:p}=await read('/projects/api/v3/projects/'+id+'.json');
      if(String(p?.id)!==id || !p.name || /[<>\r\n@]|https?:/i.test(p.name))return;
      // A title can trip financial screening even when a member supplies
      // the exact link. Withhold the title, not the verified task counts.
      const restricted=financial(p.name);
      if(restricted && !linked)return;
      return {id,name:restricted?'the linked project':p.name.slice(0,150),url:new URL('/app/projects/'+id,process.env.TEAMWORK_BASE_URL).href};
    }));
    const projects=allowed.filter(Boolean);
    if(!projects.length)return {fallback:unavailable};
    let managed;
    const valid=async()=>{
      try {
        const fresh=AbortSignal.timeout(5000);
        const verify=path=>get(path,{signal:fresh,timeoutMs:3500});
        const [current,...members]=await Promise.all([identity(),...projects.map(p=>projectMember(verify,p.id,person))]);
        return !fresh.aborted && person===current && members.every(Boolean) && (!managed || await managed.verify());
      } catch {return false;}
    };
    let evidence={choices:projects};
    if(!suggestions && projects.length===1 && (linked || projects[0].name.toLowerCase()===label.toLowerCase() || candidates.length===1)) {
      const p=projects[0];
      const data=await read('/projects/api/v3/tasks.json?projectIds='+p.id+'&include=tasklists&includeCompletedTasks=false&pageSize=100&orderBy=taskduedate&orderMode=asc');
      evidence={project:p,...summary(data,p.id,agencyCalendar(now).today,financial,person)};
      if(pm)managed=await pm.insight(p.id,team,user).catch(()=>null);
      if(managed)evidence.pmReview=managed.data;
    }
    if(signal.aborted || financial(JSON.stringify(evidence)))return {fallback:unavailable};
    const clean=q=>markLinks(q).replace(links,'[link]').replace(/<[@!][^>]+>/g,'[mention]');
    return {valid,evidence,message:{role:'user',content:JSON.stringify({previousQuestions:inputs.map(clean),request:clean(text),teamwork:evidence})}};
  } catch {return {fallback:'I couldn’t finish checking Teamwork just now. I haven’t changed anything.'};}
}
module.exports={projectId,tasklistId,markLinks,projectReview,summary,unavailable};
