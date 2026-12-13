'use strict';

const {audit}=require('../source-attestation');
const {keyFor}=require('../collaboration-store');
const {fingerprint,selected,summarize,taskDigest,ranksDeadline,claimsSampleTotal,inferredTiming}=require('./agency-summary');
const historyQuestion=q=>/\b(?:meeting history|meeting notes|transcripts?|(?:last|previous|yesterday.s) (?:[\w’'-]+ ){0,5}(?:meeting|call)|past meetings?|what did we (?:say|discuss|decide)|what was (?:discussed|decided)|discussed in)\b/i.test(q);
const {asksNextDue,targetTaskName}=require('./agency-brief');
const {isPrep,riskNote,prepEvidence}=require('./social/briefs');
const cleanFollow=q=>String(q).toLowerCase().replace(/’/g,"'").trim().replace(/^(?:(?:nora|so|and|okay|then)[, ]+)+/,'').replace(/[?!.]+$/,'').trim();
const sourceFollow=q=>/^(?:where did (?:you (?:see|get|find) (?:that|it|those)|that come from)|what(?:'?s| is) (?:your|the) source|(?:can you )?(?:link|show) (?:me )?(?:the |those )?(?:sources?|tasks?|links?))(?: please)?$/.test(cleanFollow(q));
const deadlineFollow=q=>/^(?:what(?:'?s| is) (?:due|do|coming up) next|what(?:'?s| is) (?:the |our )?next (?:deadline|due date))(?: for (?:them|that client|that project))?$/.test(cleanFollow(q));
// Only carry the kind of question across clients, never its task IDs or citations.
function clientCorrection(q,prior) {
  if(!prior || !/^(?:no[, ]+|actually[, ]+|sorry[, ]+)?(?:i meant|make that|switch to)\s+/i.test(cleanFollow(q))
    || /\b(?:create|move|assign|change|book|cancel|send|update|delete|complete)\b/i.test(q))return null;
  if(asksBrief(q))return q;
  return asksNextDue(prior.question) || deadlineFollow(prior.question) ? "What's due next?" : 'Catch me up';
}
function taskFollow(q) {
  return /^(?:(?:who (?:owns|handles|has)|who(?:'s| is) (?:on|assigned to|responsible for)) (?:that|it|this|those|the (?:first|second|third|last) one)(?: task)?|when(?:'s| is) (?:it|that|this) due|what(?:'s| is) (?:its|the|that task's) (?:due date|status)|is (?:it|that) (?:done|complete|finished)|(?:(?:what|how) about )?the (?:first|second|third|last) one)$/.test(cleanFollow(q));
}
function taskPointers(sources) {
  return sources.flatMap(s => {
    const id = /\/app\/tasks\/(\d+)$/.exec(s.url)?.[1];
    return id && s.resource?.startsWith('agency:teamwork:') ? [{id, project:s.documentId, title:s.title}] : [];
  });
}
function asksBrief(q) {
  if (/^(?:(?:hey\s+)?nora[,\s]+)?(?:(?:could|can|would|will)\s+you\s+)?(?:please\s+)?(?:change|create|stop|move|upload|file|schedule|reschedule|book|cancel|assign|reassign|set|add|remove|mark|complete|rename|send|post|update(?!\s+me\b))\b/i.test(q))return false;
  return isPrep(q) || historyQuestion(q) || asksNextDue(q) || /\b(?:brief(?:ing)?|rundown|catch me up|update me|status|what.s (?:new|happening|going on|the latest)|what is going on|how (?:are things|is .{1,90} (?:doing|going))|where (?:are we|do things stand)|bring me up to speed)\b/i.test(q);
}
function readableSection(section,scope,client) {
  if(section.type==='confluence')return scope?.revision===section.revision && scope?.resources.includes(section.grant);
  return scope?.resources.some(id=>{
    const r=scope.catalog[id];
    if(r?.type!==section.type)return false;
    if(r.type==='meeting')return r.botId===section.key;
    if(r.type==='wiki')return r.vault===section.key;
    if(r.type==='fleet')return r.agentSlug===section.key && r.clientName===client.name;
    if(r.type==='teamwork')return String(r.projectId)===section.key;
    return false;
  });
}
const denied='I can’t share that client brief with this audience.';
const none='I don’t have a meeting record I can share with everyone here. Private notes are available only to verified attendees.';
const enabled=()=>process.env.NORA_AGENCY_BRIEFS==='1' && process.env.NORA_KNOWLEDGE_ENABLED==='1';

function agencyDelivery({personal,briefs,access,history,documents,store,financial,serialize,post,botId,slackScopeNow,workspace,reviews,synthesize=summarize}) {
  async function respond(q,client,audience,signal,prior,options={}) {
    const citing=sourceFollow(q);
    const pointers=prior?.tasks || [];
    const ordinal=/\b(first|second|third|last) one\b/i.exec(q)?.[1].toLowerCase();
    const index=ordinal ? {first:0,second:1,third:2,last:pointers.length-1}[ordinal] : 0;
    const targeted=pointers.length && (taskFollow(q) || (citing && taskFollow(prior.question)));
    if(targeted && ((!ordinal && pointers.length>1) || !pointers[index])) {
      return {text:'Which task do you mean? You can say the first or second one.',sources:[],clarify:true};
    }
    const pointer=targeted ? pointers[index] : null;
    if(citing && !prior?.urls?.length)return {text:"I don’t have a verified source for my previous answer here.",sources:[]};
    if(citing)q=prior.question;
    const first=await audience();
    if(!first.staff && !first.scope?.resources.length)return {text:denied,sources:[]};
    const brief=client.id==='meetings' ? {meetings:await briefs.meetingList(),sections:[]} : await briefs.read(client.id);
    if(!brief)return {text:'A current brief is not available for this audience yet.',sources:[]};
    const target=pointer?.title || targetTaskName(q,client);
    const hist=(options.route==='history'||historyQuestion(q)) && !target && !isPrep(q);
    const due=asksNextDue(q);
    const meetings=(brief.meetings||[]).filter(m=>first.staff||readableSection({type:'meeting',key:m.id},first.scope,client));
    let pages;
    if(hist) {
      if(!first.staff && !brief.sections.some(s=>readableSection(s,first.scope,client)))return {text:denied,sources:[]};
      if(!first.users?.length || first.channel || (!first.staff&&!meetings.length))return {text:none,sources:[]};
      if(!await history.linked(first.users))return {text:none+' To link your accounts, type “Nora link my Slack” in Zoom while signed in and Nora will DM you a code.',sources:[]};
      pages=await history.pages(meetings,first.users,signal);
      if(!pages.length)return {text:none,sources:[]};
    } else {
      pages=(brief.sections||[]).filter(s=>first.staff || readableSection(s,first.scope,client));
      if(target || due)pages=pages.filter(s=>s.type==='teamwork');
      if(pointer)pages=pages.filter(s=>s.key===pointer.project);
      if(briefs.currentSections)pages=await briefs.currentSections(pages,client,signal,q,pointer);
      if(!target && !due && documents && first.scope)pages.push(...await documents.read(client,first.scope,signal));
      if(!target && !due && !first.channel && meetings.length && first.users?.length && await history.linked(first.users))
        pages.push(...await history.pages(meetings,first.users,signal));
    }
    if(pointer && !pages.some(p=>p.matches))return {text:'I couldn’t verify that task for this audience. Which task link should I check?',sources:[]};
    if(!pages.length)return {text:first.staff?'There are no current shareable source records for this client.':denied,sources:[]};
    const deadlines=pages.filter(s=>s.type==='teamwork' && Object.hasOwn(s,'nextDue'));
    const evidence=target ? pages : deadlines.length ? deadlines : isPrep(q) ? prepEvidence(pages) : selected(pages);
    // A cached synthesis inherits every input permission, including inputs without an inline citation.
    // Colloquial overviews use the same evidence rules as the hourly snapshot.
    // A recent-task sample cannot establish the client's next deadline or release date.
    const overview= !hist && !target && !due && (
      /^(?:(?:hey|nora|please|and|so)[,\s]+)*(?:catch me up|bring me up to speed|what(?:['’]s| is) going on|how are things|give me (?:the |a )?(?:current )?(?:brief|rundown))\s*(?:(?:on|with|at|for)\s+[^?!.]+)?[?!.]*$/i.test(q.trim()) ||
      /^(?:how|what) about [^?!.]+[?!.]+\s*catch me up[?!.]*$/i.test(q.trim()) ||
      /^(?:current |client )?brief[?!.]*$/i.test(q.trim()));
    const canReuse=overview && fingerprint(evidence)===brief.hash && brief.summary &&
      !inferredTiming(brief.summary.text) && !ranksDeadline(brief.summary.text) && !claimsSampleTotal(brief.summary.text) && brief.summary;
    let summary, taskRefs;
    const taskRef=(s,t)=>/^\d+$/.test(t?.id) ? {...s,title:t.name,url:new URL('/app/tasks/'+t.id,s.url).href} : s;
    if(target && pages.some(s=>s.matches)) {
      const matches=evidence.flatMap((s,i)=>(s.matches||[]).filter(t=>!pointer || t.id===pointer.id).map(task=>({task,i})));
      if(matches.length===1 && !evidence.some(s=>s.more)) {
        const {task,i}=matches[0];
        taskRefs=[taskRef(evidence[i],task)];
        const owner=task.owners?'Assigned to '+task.owners+'.':'No named assignee is listed.';
        const due=task.date?'Due '+task.date+'.':'No due date is listed.';
        const status=task.name+': '+(task.status||'status unspecified')+'.';
        let text=status+' '+owner+(task.date?' '+due:'');
        if(pointer && /^who\b/i.test(cleanFollow(q)))text=owner;
        if(pointer && /^when\b|due date/i.test(cleanFollow(q)))text=due;
        summary={text,refs:[i]};
      } else summary={text:matches.length?'Which Teamwork task did you mean? Send its link so I can identify it exactly.':'I couldn’t match that title in the shared Teamwork results. What is the task link?',refs:[]};
    } else if(deadlines.length) {
      const upcoming=deadlines.flatMap(s=>(s.upcoming || [s.nextDue]).filter(Boolean).map(task=>({task,s})))
        .sort((a,b)=>a.task.date.localeCompare(b.task.date));
      const nearest=upcoming.filter(({task})=>task.date===upcoming[0].task.date).slice(0,3);
      taskRefs=nearest.map(({task,s})=>taskRef(s,task));
      summary=nearest.length ? {text:nearest.map(({task})=>task.name+' is due '+task.date+(task.owners?' ('+task.owners+')':'')+'.').join(' '),refs:[]}
        : {text:'I found no upcoming dated task in the shared Teamwork records I checked.',refs:[0]};
    } else if(citing)summary={text:'',refs:evidence.map((_,i)=>i)};
    else if(overview) {
      try {
        // Leave time to deliver a verified task when the model is slow.
        const budget=AbortSignal.timeout(5500);
        summary=canReuse || await synthesize(client.name,evidence,financial,signal ? AbortSignal.any([signal,budget]) : budget);
      }
      catch(error) {
        signal?.throwIfAborted();
        summary=taskDigest(evidence,financial);
        if(!summary)throw error;
      }
    } else if(isPrep(q)) {
      try {summary=await synthesize(client.name,evidence,financial,signal,q);}
      catch {
        signal?.throwIfAborted();
        const digest=taskDigest(evidence,financial);
        summary=digest ? {...digest,text:'I couldn’t verify a full recap. '+digest.text} :
          {text:'I couldn’t verify a discussion point from the available records.',refs:[]};
      }
    } else summary=await synthesize(client.name,evidence,financial,signal,q);
    // Add at most one optional detail to an answer already requested.
    // No ambient messages, reminders or private preferences in shared rooms.
    if((overview || isPrep(q)) && !citing && !first.channel && options.privateDm && options.reserve) {
      const note=riskNote(evidence,summary,options.previous,options.profile,isPrep(q));
      if(note && !financial(note.text) && await options.reserve(note.warning))summary=note;
    }
    const last=await audience();
    if(!last.staff && !last.scope?.resources.length)return {text:denied,sources:[]};
    if(evidence.some(s=>s.type==='confluence' && !readableSection(s,last.scope,client)))return {text:denied,sources:[]};
    if(evidence.some(p=>p.type==='meeting')) {
      if(last.channel || !last.users?.length || last.users.length!==first.users.length || last.users.some(id=>!first.users.includes(id)))return {text:none,sources:[]};
      for (const p of evidence.filter(s=>s.type==='meeting')) if((!last.staff&&!readableSection(p,last.scope,client))||!await history.allowed(p.key,last.users,signal))return {text:none,sources:[]};
    }
    if(!last.staff && !evidence.filter(p=>p.type!=='meeting').every(p=>readableSection(p,last.scope,client)))return {text:denied,sources:[]};
    if(summary?.extractive)summary={...summary,text:'I could only verify a partial update. '+summary.text};
    let refs=taskRefs?.length ? taskRefs : summary.refs.map(i=>evidence[i]).filter(Boolean);
    if(citing)refs=refs.filter(s=>prior.urls.includes(s.url));
    const text=citing ? (refs.length?'I used '+refs.slice(0,3).map(s=>s.title).join(' and ')+'.':'I can’t verify the same source for this audience now.') : summary.text;
    return {text,...(summary.warning && {warning:summary.warning}),
      ...require('../reply-checks').sourceCheck(text,refs.map(r=>r.title+' '+r.text)),sources:refs.slice(0,3)
      .map(s=>({title:s.title,url:s.url,resource:'agency:'+s.type+':'+s.key,documentId:s.key}))};
  }
  async function inbound(body,attestation,prepare=false) {
    if(!enabled())return false;
    const e=body.event||{};
    if(body.team_id!==workspace() || e.bot_id || e.app_id || e.subtype || !['message','app_mention'].includes(e.type))return false;
    const direct=e.channel_type==='im' && /^D[A-Z0-9]+$/.test(e.channel||'');
    const origin={inboundTs:e.ts,team:body.team_id,user:e.user,channel:e.channel,direct,thread:direct?e.thread_ts:(e.thread_ts||e.ts)};
    if(!e.user || !audit(attestation).complete_chain_verified || (!direct && e.type!=='app_mention' && !e.thread_ts))return false;
    const q=String(e.text||'').replace('<@'+botId()+'>','').trim();
    const route=require('../../surfaces/slack/turn').turn(e)?.route;
    const code=direct && /^link zoom ([0-9a-f]{32})$/i.exec(q);
    const topic=keyFor('agencytopic',[origin.team,origin.channel,direct?origin.user:origin.thread,...(direct && origin.thread ? [origin.thread] : [])]);
    return serialize(topic,async()=>{
      const prev=await store.read(topic);
      const active=prev?.expires>Date.now();
      if(!direct && e.type!=='app_mention' && !active)return false;
      const citing=active && sourceFollow(q);
      const linked=active && prev.tasks?.length && taskFollow(q);
      const correction=clientCorrection(q,active && prev);
      const asking=route ? ['brief','history'].includes(route) || (active && route==='followup') : asksBrief(q);
      if(!code && !prepare && !asking && !citing && !linked && !correction){
        if(active)await store.update(topic,()=>({expires:0}));
        return false;
      }
      if(!code)await briefs.warm();
      // Resolve the client after preceding turns have finished posting, including a client switch.
      const follow=linked || citing || deadlineFollow(q) || route==='followup' || /^(?:what did we|what was|what.s in|what happened|what were)/i.test(q);
      const named=briefs.client(q);
      if(correction && !named) {
        await store.update(topic,()=>({expires:0}));
        return false;
      }
      const client=named || (active && follow && briefs.client(prev.clientName)) ||
        (direct && /\b(?:my meeting history|my last (?:call|meeting)|meetings? I attended)\b/i.test(q) && {id:'meetings',name:'My meetings'});
      if(!code && !client && !historyQuestion(q) && !/\bclient brief\b/i.test(q)){
        if(active)await store.update(topic,()=>({expires:0}));
        return false;
      }
      const receipt=keyFor('agencydelivery',[origin.team,origin.channel,e.ts]);
      const claim=await store.update(receipt,v=>v?null:{expires:Date.now()+86400000});
      if(!claim.changed)return true;
      let deliveryStarted=false;
      try {
        if(code){const ok=await access.redeem(code[1],origin);await post(origin,ok?'Your signed-in Zoom account is linked.':'That link could not be verified.');return true;}
        if(!client){await post(origin,'Which client is this for? I need a verified client and audience to share a brief.');return true;}
        const audience=async()=>{
          const users=direct ? await access.slackAudience(origin,botId()).catch(()=>[]) : [];
          return {staff:direct && users.length>0,users,channel:!direct,scope:slackScopeNow(origin)};
        };
        const question=prepare ? 'Meeting prep. '+q : correction || q;
        const result=await respond(question,client,audience,AbortSignal.timeout(30000),citing || linked ? prev : undefined,
          {route,privateDm:direct,profile:direct && personal?.profile?.(attestation),previous:active && prev.clientName===client.name && prev,
            reserve:async marker=>{
              const id=keyFor('briefwarning',[origin.team,origin.user,client.id,marker]);
              return (await store.update(id,r=>r?.expires>Date.now()?null:{expires:Date.now()+86400000}).catch(()=>({}))).changed;
            }});
        const links=result.sources.map(s=>'<'+s.url+'|'+s.title.replace(/[<>|&]/g,' ')+'>');
        const bulletStyle=direct && personal?.style(attestation)?.includes('short bullets') && !/\b(?:paragraphs?|one sentence)\b/i.test(q);
        const sentences=result.text.split(/(?<=\.) (?=[A-Z])/);
        const formatted=bulletStyle && sentences.length>1 ? sentences.map(s=>'• '+s).join('\n') : result.text;
        const plain=formatted.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
        deliveryStarted=true;
        const delivered=await post(origin,[plain,links.join(' · ')].filter(Boolean).join('\n'),
          {sourceMismatch:result.sourceMismatch,revision:direct && 'brief:'+client.id+':'+(slackScopeNow(origin)?.revision||'staff')});
        const tasks=taskPointers(result.sources);
        if(delivered?.ok && !result.clarify){
          const warning=result.warning ? {warning:result.warning,warningUntil:Date.now()+1800000} :
            active && prev.clientName===client.name ? {warning:prev.warning,warningUntil:prev.warningUntil} : {};
          await store.update(topic,()=>({...warning,clientName:client.name,question:citing?prev.question:question,tasks,urls:result.sources.map(s=>s.url),expires:Date.now()+3600000}));
          if(direct)await personal?.remember(attestation,tasks.map(t=>t.id)).catch(()=>{});
        }
        if(result.sources.length && client.id!=='meetings')await reviews?.remember(origin,delivered,q,client.id);
      }catch{
        // A bookkeeping failure after Slack accepted the answer is not a
        // failed lookup. Never follow a delivered brief with a false apology.
        if(deliveryStarted)return true;
        await store.update(topic,()=>({expires:0}));
        await post(origin,'I couldn’t verify a current brief and its audience for this request.');}
      return true;
    });
  }
  return {inbound,respond,asksBrief,enabled};
}
module.exports={agencyDelivery,asksBrief,readableSection,historyQuestion,sourceFollow,deadlineFollow,taskFollow,taskPointers,clientCorrection};
