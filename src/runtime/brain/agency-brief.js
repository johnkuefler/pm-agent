'use strict';

const { decode, fleetRuns } = require('../../integrations/knowledge-mcp');
const { keyFor } = require('../collaboration-store');
const { directory, norm } = require('./agency-directory');
const { fingerprint, scheduledSummary, selected, ranksDeadline, claimsSampleTotal } = require('./agency-summary');
const HOUR = 3600000;
const registryKey = keyFor('agencyregistry','clients');
const briefKey = id => keyFor('agencybrief',id);
const {locked,sharedTask}=require('../../integrations/teamwork-visibility');
const clean = text => String(text || '').replace(/\s+/g,' ').trim();
const wordMatch = (text, name) => (' '+norm(text)+' ').includes(' '+norm(name)+' ');
function targetTaskName(question,client) {
  if (!/\b(?:who (?:owns|handles|is assigned)|task|assignee|teamwork)\b/i.test(question))return '';
  if (/\b(?:wiki|confluence|fleet|meeting notes|transcript)\b/i.test(question))return '';
  const title=/\bstatus of (?:the )?([^?!,]+?)(?:\s+and who\b|[,?!]|$)/i.exec(question)?.[1];
  if(!title || /\b(?:call|meeting|project|client)\s*$/i.test(title))return '';
  let name=norm(title).replace(/^task (?:called |named )?/,'');
  for(const alias of [client.name,...(client.aliases||[])].map(norm).sort((a,b)=>b.length-a.length)) {
    if(name.startsWith(alias+' ')) {name=name.slice(alias.length+1);break;}
    if(name===alias)return '';
  }
  return name.length>=4 && name.length<=180 ? name : '';
}

function matchClient(text, clients, short=false) {
  const tokens=String(text).match(/[\p{L}0-9]+/gu)||[], phrase=norm(text);
  const identifiable=name=>norm(name).length>=4 || tokens.includes(name) ||
    phrase===norm(name) || (norm(name).length>=2 && new RegExp('(?:^| )(?:for|on|about|with|from|at) '+norm(name)+'(?: |$)').test(phrase)) ||
    (short && tokens.includes(name.toUpperCase()));
  // A spoken regional name can omit "of KC". Ambiguous shortened names still require clarification.
  const aliases=r=>r.aliases.flatMap(name=>/^.+\s+.+\s+of\s+[A-Z]{2,3}$/.test(name)
    ? [name,name.replace(/\s+of\s+[A-Z]{2,3}$/,'')] : [name]);
  const matches=clients.flatMap(r=>aliases(r).filter(name=>name && identifiable(name) && wordMatch(text,name))
    .map(name=>({r,size:norm(name).length}))).sort((a,b)=>b.size-a.size);
  if (!matches.length || matches.some(m=>m.size===matches[0].size && m.r.id!==matches[0].r.id)) return null;
  return matches[0].r;
}

// A title may use a shared acronym. Require a unique project term
// alongside it, and never combine two unrelated clients in a single brief.
function meetingClient(title,clients){
  const matches=clients.filter(c=>matchClient(title,[c],true));
  if(matches.length<=1)return matches[0]||null;
  const common=matches[0].aliases.filter(a=>a.length>=2&&wordMatch(title,a)&&
    matches.every(c=>c.aliases.some(alias=>norm(alias)===norm(a))));
  if(!common.length)return null;
  const words=norm(title).split(' ').filter(w=>w.length>=4&&!/^(meeting|call|team|check|internal|external|weekly|monthly|work|project|planning|review|status|discussion|update|session|development|support|ongoing|client|sync|kickoff|rebuild)$/.test(w));
  const candidates=matches.filter(c=>c.projects.some(p=>words.some(w=>wordMatch(p.name,w)&&
    !matches.some(other=>other!==c&&other.projects.some(row=>wordMatch(row.name,w))))));
  return candidates.length===1?candidates[0]:null;
}
function briefState(row,stamp=Date.now()){
  if(row?.unconfigured && !row.sections?.length && row.updated && stamp-row.updated<2*HOUR)return 'unconfigured';
  if(!row?.updated||stamp-row.updated>=2*HOUR||!row.summary?.text||!row.sections?.length)return 'failed';
  return row.failures||row.summary.extractive||stamp-row.updated>70*60000?'degraded':'healthy';
}

function agencyBriefs({store,db,call,twGet,financial,affect,now=Date.now,logger=console}) {
  let clients=[], registryAt=0, meetings={};
  async function warm() {
    if(registryAt && now()-registryAt<2*HOUR)return;
    const saved=await store.read(registryKey);
    if(saved?.format===2 && now()-saved.updated<2*HOUR) {
      clients=saved.clients;registryAt=saved.updated;meetings=saved.history||{};
    }
  }
  const safe = x => x && !financial(x);
  const invoke=async (s,n,args,signal)=>decode(await call(s,n,args,signal));
  async function project(p,signal,deadlines=false,target='',prep=false,after=0) {
    const today = require('../../lib/scheduling').agencyCalendar(new Date(now())).today;
    const yesterday = new Date(Date.parse(today)-86400000).toISOString().slice(0,10);
    const window = deadlines ? '&includeCompletedTasks=false&orderBy=taskduedate&orderMode=asc&dueAfter=' + yesterday : '';
    const search=after ? '&includeCompletedTasks=true&showCompletedLists=true&orderBy=completedat&orderMode=desc&completedAfter='+
      new Date(after-86400000).toISOString().slice(0,10) :
      prep ? '&includeCompletedTasks=false' : target ? '&includeCompletedTasks=true&searchTerm='+encodeURIComponent(target) : window;
    const data=await twGet('/projects/api/v3/tasks.json?projectIds='+p.id+'&pageSize=100&include=tasklists,users'+search,{signal});
    const rows=(data.tasks||[]).filter(t=>sharedTask(t,data.included?.tasklists,p.id) && safe(t.name))
      .filter(t=>!prep || (/^\d+$/.test(t.id) && (after
        ? t.status==='completed'&&Date.parse(t.completedAt)>after&&Date.parse(t.completedAt)<=now()
        : !t.completedAt && t.status!=='completed')))
      .filter(t=>!target || norm(t.name)===target || norm(t.name).endsWith(' '+target))
      .filter(t=>!deadlines || t.dueDate && t.dueDate.slice(0,10)>=today && t.status!=='completed')
      .sort((a,b)=>deadlines ? a.dueDate.localeCompare(b.dueDate) : String(b.updatedAt||'').localeCompare(String(a.updatedAt||'')));
    // Formatting can put a due date next to a sensitive term even when the JSON passed.
    const taskLine=t=>[t.name,t.status,t.owners,t.date&&'due '+t.date].filter(Boolean).join(' | ');
    const safeRows=rows.map(t=>{
      const owners=(t.assignees||[]).filter(a=>!a.type || a.type==='user' || a.type==='users').map(a=>data.included?.users?.[a.id])
        .filter(Boolean).map(u=>[u.firstName,u.lastName].filter(Boolean).join(' '));
      return {id:String(t.id),name:t.name,status:t.status,owners:owners.join(', '),date:t.dueDate?.slice(0,10),
        ...(after&&{completedAt:t.completedAt})};
    }).filter(t=>safe(JSON.stringify(t)) && safe(taskLine(t)));
    if(prep){
      // Retain the binding between each deliverable and its own link, date and
      // assignees. A project-level excerpt lets the writer mix adjacent rows.
      return safeRows.map(task=>({type:'teamwork',key:p.id,title:p.name,task,
        url:new URL('/app/tasks/'+task.id,process.env.TEAMWORK_BASE_URL).href,
        text:taskLine({...task,owners:''}),at:now()}));
    }
    const candidates=safeRows.slice(0,6);
    const blocker=safeRows.find(t=>t.status==='blocked' && /^\d+$/.test(t.id));
    // Reserve one of the existing six sample slots for an explicit blocker.
    // Never change the ordering of a deadline query or an exact task lookup.
    if(blocker && !deadlines && !target && !candidates.includes(blocker))candidates[5]=blocker;
    const lines=candidates.map(taskLine);
    return {type:'teamwork',key:p.id,title:p.name,url:new URL('/app/projects/'+p.id,process.env.TEAMWORK_BASE_URL).href,
      ...(rows[0]?.updatedAt && {activityAt:rows[0].updatedAt}),
      text:lines.join('\n') || 'No shareable tasks in the current task list.',at:now(),
      ...(candidates.some(t=>t.status==='blocked') && {blocked:true,blocker}),
      ...(deadlines && {nextDue:candidates[0] || null,upcoming:candidates,more:Boolean(data.meta?.page?.hasMore)}),
      ...(target && {matches:candidates,more:Boolean(data.meta?.page?.hasMore)})};
  }
  async function fleet(r,a,signal,prep=false) {
    const result=await invoke('fleet','list_agent_runs',{slug:a.slug,limit:5},signal);
    if (result.slug!==a.slug || !Array.isArray(result.runs)) throw new Error('Fleet agent changed');
    const runs=fleetRuns(result,financial).slice(0,2);
    if(prep)return runs.filter(run=>!/\b(?:quiet run|nothing to (?:act on|do)|no (?:new |actionable )?work|no[- ]op)\b/i.test(run.summary))
      .map(run=>({type:'fleet',key:a.slug,title:r.name+' / '+a.slug,url:'https://fleet.limelightmarketing.com/agents/'+a.slug+'?tab=runs',
        text:clean(run.summary).slice(0,650) || clean(run.status),at:now(),updated:run.finishedAt||run.startedAt}));
    const text=runs.map(run=>[run.finishedAt||run.startedAt,run.status,clean(run.summary).slice(0,650)].filter(Boolean).join(' | ')).join('\n');
    return {type:'fleet',key:a.slug,title:r.name+' / '+a.slug,url:'https://fleet.limelightmarketing.com/agents/'+a.slug+'?tab=runs',text:text||'No recent shareable run summary.',at:now()};
  }
  async function wiki(vault,signal,prep=false) {
    const idx=await invoke('wiki','wiki_index',{vault},signal);
    if (idx.vault!==vault || !Array.isArray(idx.pages)) throw new Error('Wiki binding changed');
    const eligible=idx.pages.filter(p=>/^[\w-]+(?:\/[\w-]+)*\.md$/i.test(p.path) && !/(?:^|\/)(?:AGENTS|CLAUDE)\.md$/i.test(p.path) && safe(p.title));
    eligible.sort((a,b)=>String(b.updated_at||'').localeCompare(String(a.updated_at||'')));
    await store.update(keyFor('agencywiki',vault),()=>({vault,updated:now(),pages:eligible.map(p=>({path:p.path,title:p.title,updated:p.edited_at || p.updated_at}))}));
    // A recent edit can be stale or contain restricted material. Keep looking inside this vault.
    for (let i=0; i<eligible.length; i+=3) {
      signal?.throwIfAborted();
      const batch=await Promise.allSettled(eligible.slice(i,i+3).map(async p=>{
        const page=await invoke('wiki','wiki_read',{vault,path:p.path},signal);
        if(page.vault!==vault || page.path!==p.path || page.edit_is_stale || !safe(page.content)) return null;
        // The source list in wiki front matter can exceed the entire excerpt.
        const body=prep ? page.content.replace(/^\uFEFF?---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/,'') : page.content;
        const text=clean(body).slice(0,1400);
        if (!safe(text)) return null;
        return {type:'wiki',key:vault,title:p.title,url:'https://dashboard.tools.limelightmarketing.com/strategy/wiki/v/'+vault+'?path='+encodeURIComponent(p.path),
          text,at:now(),updated:p.updated_at};
      }));
      signal?.throwIfAborted();
      const usable=batch.filter(r=>r.status==='fulfilled' && r.value).map(r=>r.value);
      if (usable.length) return usable;
      if (batch.every(r=>r.status==='rejected')) throw new Error('Wiki reads unavailable');
    }
    throw new Error('No shareable wiki page found');
  }
  async function history(all) {
    // Keep private evidence behind the original transcript grant. Never copy it to the general client brief.
    const {rows}=await db.q("SELECT t.bot_id AS id,a.value->'meta'->>'title' AS title,t.ended FROM "+db.DB_SCHEMA+".transcripts t LEFT JOIN "+db.DB_SCHEMA+".app_state a ON a.key='meeting-assistance:'||t.bot_id WHERE t.utterance_count>0 AND t.ended IS NOT NULL ORDER BY t.ended DESC");
    const recovered=new Map((await store.scan('attendance')).filter(r=>r.value.verified).map(r=>[r.value.id,r.value.title]));
    const assigned=new Map(),unassigned=[];
    for (const row of rows) {
      if (!/^[\w-]+$/.test(row.id)) continue;
      const title=row.title || recovered.get(row.id);
      const r=title && safe(title) && meetingClient(title,all);
      if (!r){unassigned.push({id:row.id,date:row.ended});continue;}
      if (!assigned.has(r.id)) assigned.set(r.id,[]);
      assigned.get(r.id).push({id:row.id,date:row.ended});
    }
    return {assigned,unassigned,inventory:rows.length};
  }
  async function refresh(r,historyIds,signal) {
    const key=briefKey(r.id),stamp=now();
    const claim=await store.update(key,prev=>prev?.next>stamp&&!prev.unconfigured&&!(prev.summary?.extractive&&!prev.status&&!prev.attempt)?null:{...prev,unconfigured:false,next:stamp+120000,attempt:stamp,
      forecast:affect?.forecast(prev?.observation,stamp)});
    if(!claim.changed)return;
    const jobs=[...r.projects.map(p=>()=>project(p,signal)),...r.agents.map(a=>()=>fleet(r,a,signal)),...r.vaults.map(v=>()=>wiki(v,signal))];
    if(!jobs.length){
      // Only a new directory snapshot can supply a source. Do not ask the
      // summarizer to fill the gap or retry it as a failing connection.
      await store.update(key,prev=>prev?.attempt!==stamp?null:{client:r.id,name:r.name,sections:[],meetings:historyIds,
        unconfigured:true,status:'unconfigured',updated:stamp,next:stamp+HOUR});
      return false;
    }
    const sections=[];let failures=0;
    for(let i=0;i<jobs.length;i+=3) {
      signal?.throwIfAborted();
      for(const result of await Promise.allSettled(jobs.slice(i,i+3).map(fn=>fn()))) {
        const shareable=result.status==='fulfilled' ? [result.value].flat().filter(p=>safe(p.text)) : [];
        if (shareable.length) sections.push(...shareable);
        else failures++;
      }
    }
    signal?.throwIfAborted();
    const evidence=selected(sections), hash=fingerprint(evidence);
    let summary=claim.value.hash===hash && !claim.value.summary?.extractive && !ranksDeadline(claim.value.summary?.text) && !claimsSampleTotal(claim.value.summary?.text) ? claim.value.summary : null;
    const synthesisIssues=summary ? claim.value.synthesisIssues || [] : [];
    if(!summary) {
      summary=await scheduledSummary(r.name,evidence,financial,signal,synthesisIssues);
      if (!summary) failures++;
    }
    signal?.throwIfAborted();
    const status=briefState({updated:stamp,sections,summary,failures},stamp);
    const healthy=status==='healthy';
    const retries=healthy?0:Math.min(5,(claim.value.retries||0)+1);
    const outcome=affect?.outcome(claim.value.observation,claim.value.forecast,healthy,stamp);
    const delay=healthy?HOUR:Math.min(30*60000,Math.max(outcome?.retryMs||0,3*60000*2**(retries-1)));
    const saved=await store.update(key,prev=>prev?.attempt!==stamp?null:{client:r.id,name:r.name,sections,hash,summary,meetings:historyIds,failures,updated:stamp,
      ...(synthesisIssues.length && {synthesisIssues}),
      status,retries,observation:outcome?.observation,next:stamp+delay});
    return saved.changed && healthy;
  }
  async function tick({signal}={}) {
    const stamp=now();const prior=await store.read(registryKey);
    if(prior?.format!==2 || !prior?.updated || prior.refreshRequested || stamp-prior.updated>=HOUR) {
      const claim=await store.update(registryKey,v=>v?.lease>stamp?null:{...v,lease:stamp+90000});
      if(claim.changed) {
        try {
          const all=await directory({call,twGet,financial,signal,previous:prior?.clients});
          const h=await history(all);
          await store.update(registryKey,v=>v?.lease===stamp+90000?{format:2,clients:all,history:Object.fromEntries(h.assigned),unassigned:h.unassigned,inventory:h.inventory,updated:stamp}:null);
        } catch(e){await store.update(registryKey,v=>v?.lease===stamp+90000?{...v,lease:0}:null);throw e;}
      }
    }
    let current=await store.read(registryKey);
    if(current?.format!==2 || !current.updated || stamp-current.updated>2*HOUR) {clients=[];return;}
    if(stamp-(current.historyAt||current.updated)>=300000) {
      const h=await history(current.clients);
      current=(await store.update(registryKey,v=>v.updated===current.updated?{...v,history:Object.fromEntries(h.assigned),unassigned:h.unassigned,inventory:h.inventory,historyAt:stamp}:null)).value;
    }
    meetings=current.history||{};
    clients=current.clients;registryAt=current.updated;
    const due=(await Promise.all(clients.map(async r=>{
      const previous=await store.read(briefKey(r.id));
      const legacy=previous?.summary?.extractive&&!previous.status&&!previous.attempt;
      const connected=previous?.unconfigured && (r.projects.length||r.vaults.length||r.agents.length);
      return {r,next:legacy||connected?0:previous?.next||0,updated:previous?.updated||0,previous:previous?.observation};
    }))).filter(p=>p.next<=stamp).sort((a,b)=>a.next-b.next);
    const plan=await affect?.schedule(due,stamp);
    const concurrency=plan?.concurrency || 4;
    let consolidated=false;
    for(let i=0;i<Math.min(due.length,16);i+=concurrency) {
      signal?.throwIfAborted();
      const refreshed=await Promise.all(due.slice(i,Math.min(16,i+concurrency)).map(({r})=>refresh(r,current.history?.[r.id]||[],signal)));
      if(i===0)consolidated=refreshed[0]===true;
    }
    if(plan?.consolidateFirst && consolidated)await affect.consolidated(stamp);
  }
  async function health(){
    const reg=await store.read(registryKey);
    const counts={healthy:0,degraded:0,failed:0};
    const saved=new Map((await store.scan('agencybrief')).map(({value})=>[value.client,value]));
    const problems=[];
    for(const c of reg?.clients||[]){
      const b=saved.get(c.id),state=briefState(b,now());
      if(state==='unconfigured')counts.unconfigured??=0;
      counts[state]++;
      if(state!=='healthy')problems.push({name:c.name,state,next:b?.next||null});
    }
    const history=Object.values(reg?.history||{}).flat();
    const dir=await store.read(require('./history-directory').directoryKey);
    const attendance=(await store.scan('attendance')).map(r=>r.value);
    const accounts=dir?.entries||{};
    const covered=attendance.filter(r=>r.signedInOnly&&r.verified&&r.refreshAfter>now()&&
      r.accounts.some(id=>Object.hasOwn(accounts,keyFor('zoomidentity',id)))).length;
    return {...counts,problems,covered,enrolled:Object.keys(accounts).length,updated:reg?.updated||null,meetings:reg?.inventory||0,matched:history.length};
  }
  return {warm,tick,health,clients:()=>now()-registryAt<2*HOUR?clients:[],client:q=>now()-registryAt<2*HOUR?matchClient(q,clients):null,
    prepTasks:(p,signal,after)=>project(p,signal,'','',true,after),
    async prepareSources(client,signal){
      const routes=[...client.projects.map(p=>['teamwork',()=>project(p,signal,'','',true)]),
        ...client.agents.map(a=>['fleet',()=>fleet(client,a,signal,true)]),...client.vaults.map(v=>['wiki',()=>wiki(v,signal,true)])];
      const sections=[],missing=new Set();
      for(let i=0;i<routes.length;i+=4){
        signal.throwIfAborted();
        const results=await Promise.allSettled(routes.slice(i,i+4).map(([,fn])=>fn()));
        results.forEach((r,j)=>{
          const pages=r.status==='fulfilled'?[r.value].flat().filter(p=>safe(p?.text)&&safe(p.title)):[];
          if(r.status==='rejected'||(!pages.length&&routes[i+j][0]==='wiki'))missing.add(routes[i+j][0]);
          sections.push(...pages);
        });
      }
      return {sections,missing:[...missing]};
    },
    async currentSections(sections,client,signal,question,pointer,detail) {
      return Promise.all(sections.map(async s=>{
        if(s.type==='teamwork')return project(client.projects.find(p=>p.id===s.key),signal,detail==='deadline',pointer ? norm(pointer.title) : targetTaskName(question,client));
        if(s.type!=='fleet' || detail==='overview')return s;
        const agent=client.agents.find(a=>a.slug===s.key);
        if(!agent)return null;
        try{return await fleet(client,agent,signal);}
        catch{signal?.throwIfAborted();return null;}
      })).then(rows=>rows.filter(Boolean));
    },
    async meetingList(){return (await db.listTranscripts()).filter(t=>t.ended && t.utterance_count>0)
      .map(t=>({id:t.bot_id,date:t.ended})).sort((a,b)=>Date.parse(b.date)-Date.parse(a.date));},
    async read(id,snapshot){
      const client=clients.find(c=>c.id===id);
      if(!client)return null;
      const b=snapshot || await store.read(briefKey(id));
      if(!b?.updated || now()-b.updated>=2*HOUR)return null;
      const grants={wiki:new Set(client.vaults),teamwork:new Set(client.projects.map(p=>p.id)),fleet:new Set(client.agents.map(a=>a.slug))};
      return {...b,status:briefState(b,now()),sections:b.sections.filter(s=>grants[s.type]?.has(s.key)),meetings:meetings[id]||[]};
    }};
}
module.exports={agencyBriefs,briefState,meetingClient,briefKey,registryKey,matchClient,locked,targetTaskName};
