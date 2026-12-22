'use strict';

const {audit}=require('../source-attestation');
const {keyFor}=require('../collaboration-store');
const {fingerprint,selected,summarize,taskDigest,ranksDeadline,claimsSampleTotal,inferredTiming}=require('./agency-summary');
const {targetTaskName}=require('./agency-brief');
const {riskNote,prepEvidence}=require('./social/briefs');
function briefIntent(decision,prior) {
  // A provider can still delegate when the turn classifier timed out or a
  // partial assessment expired. Fall through to the scoped reader in that case.
  decision ??= {};
  const citing=decision.detail==='citation';
  // Focus describes the question. A self-contained new question can still
  // be about the same call. Keep an actual citation until the caller switches.
  const sameCall=decision.route==='history' && prior?.route==='history' &&
    !decision.callDate && !['another','correction'].includes(decision.detail) &&
    (decision.focus==='last' || prior.urls?.length);
  const follow=decision.route==='followup' || sameCall;
  const continuing=Boolean(prior && (follow || decision.detail==='correction' && ['brief','general'].includes(decision.route)));
  const asking=!decision.sources?.includes('wiki') && (['brief','history'].includes(decision.route) || continuing);
  const reuse=continuing && (citing || decision.detail==='correction' || prior.route==='history');
  return {asking,continuing,citing,callDate:decision.callDate || (reuse?prior.callDate:undefined),detail:reuse?prior.detail:decision.detail,
    route:reuse?prior.route:decision.route};
}
function historyClient(intent,priorName) {
  if(intent.route==='history' && (!intent.continuing || !priorName || priorName==='My meetings' || intent.detail==='personal_history'))
    return {id:'meetings',name:'My meetings'};
}
function taskPointers(sources) {
  return sources.flatMap(s => {
    const id = /\/app\/tasks\/(\d+)$/.exec(s.url)?.[1];
    return id && s.resource?.startsWith('agency:teamwork:') ? [{id, project:s.documentId, title:s.title}] : [];
  });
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

// The model selects a literal readback and supplies a subject from the
// question. Only one complete, attributed screen observation qualifies.
function screenQuote(pages,label){
  const normalize=s=>s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim();
  const name=normalize(label);
  if(!name)return;
  const matches=pages.flatMap((page,i)=>(page.observations||[])
    .filter(line=>(' '+normalize(line)+' ').includes(' '+name+' ')).map(line=>({line,i})));
  if(matches.length!==1)return;
  const {line,i}=matches[0];
  if(line.length>140 || !pages[i].text.includes(line))return;
  return {text:'The screen showed “'+line+'”.',refs:[i]};
}
function draftKey(name,question,pages){
  // The speech provider can close the same caption with a separate
  // punctuation packet. Preserve all words, internal punctuation and IDs.
  const caption=s=>typeof s==='string'?s.trim().replace(/[\s?.!…]+$/u,''):s;
  const turn=typeof question==='string' ? caption(question) :
    [caption(question.latestQuestion),caption(question.previousQuestion)];
  return JSON.stringify([name,turn,fingerprint(pages),pages.map(p=>[p.revision,p.meetingDay,p.updated,p.previouslyCited,p.attendanceVerified])]);
}
// Use the same current, shareable project samples as individual briefs. No
// cross-client transcript search or per-project network calls on a live turn.
async function spokenRoundup({store,briefs,financial,scopeNow,signal,question,history=[],synthesize=summarize}){
  const scope=scopeNow();
  const missing={text:'I couldn’t verify a current client highlight from the briefs.',sources:[]};
  if(!scope?.workspace)return missing;
  const seen=new Set(history.filter(h=>h.roundup).map(h=>h.briefTurn?.client));
  const samples=[];
  for(const {value:b} of await store.scan('agencybrief')){
    signal.throwIfAborted();
    if(!b?.client || !b.name || financial(b.name) || seen.has(b.name))continue;
    const brief=await briefs.read(b.client,b);
    if(!brief)continue;
    for(const s of brief.sections){
      if(!['teamwork','fleet'].includes(s.type) || !s.text || !s.url || financial(s.text) || financial(s.title) || financial(s.url))continue;
      const activity=Date.parse(s.activityAt || (s.type==='fleet'?s.text.split(' | ',1)[0]:'')) || 0;
      samples.push({...s,client:b.name,title:b.name+' / '+s.title,activity});
    }
  }
  samples.sort((a,b)=>Number(!!b.blocked)-Number(!!a.blocked) || b.activity-a.activity);
  const clients=new Set();
  const pages=samples.filter(s=>!clients.has(s.client) && clients.add(s.client)).slice(0,12);
  const current=()=>{
    const now=scopeNow();
    return now?.revision===scope.revision && now?.workspace===scope.workspace;
  };
  if(!pages.length || !current())return missing;
  const result=await synthesize('Agency',pages,financial,signal,{roundup:true,latestQuestion:question});
  signal.throwIfAborted();
  const page=pages[result.refs[0]];
  if(!page || result.refs.length!==1 || !current() || financial(result.text))return missing;
  return {text:result.text,sources:[{title:page.title,url:page.url,resource:'agency:'+page.type+':'+page.key,documentId:page.key}],
    briefTurn:{client:page.client,route:'brief',detail:'overview',question,urls:[page.url]}};
}
function agencyDelivery({github,semantic,personal,briefs,access,history,documents,store,financial,serialize,post,botId,slackScopeNow,workspace,reviews,synthesize=summarize}) {
  async function respond(q,client,audience,signal,prior,options={}) {
    const {detail,route,citing}=options;
    const prep=detail==='prepare';
    const pointers=prior?.tasks || [];
    const ordinal=/\b(first|second|third|last) one\b/i.exec(q)?.[1].toLowerCase();
    const index=ordinal ? {first:0,second:1,third:2,last:pointers.length-1}[ordinal] : 0;
    const targeted=pointers.length && ['owner','due','item'].includes(detail);
    if(targeted && ((!ordinal && pointers.length>1) || !pointers[index])) {
      return {text:'Which task do you mean? You can say the first or second one.',sources:[],clarify:true};
    }
    const pointer=targeted ? pointers[index] : null;
    if(citing && !prior?.urls?.length)return {text:"I don’t have a verified source for my previous answer here.",sources:[]};
    if(citing)q=prior.question;
    const first=await audience();
    const shared=Boolean(first.scope?.workspace);
    const full=shared || first.staff;
    if(!full && !first.scope?.resources.length)return {text:route==='history'?none:denied,sources:[]};
    const brief=client.id==='meetings' ? {meetings:await briefs.meetingList(),sections:[]} : await briefs.read(client.id);
    if(!brief)return {text:'A current brief is not available for this audience yet.',sources:[]};
    if(full && route!=='history' && brief.status==='unconfigured')
      return {text:'There’s no active project, client wiki or Fleet agent linked to that brief yet. Do you have a project link?',sources:[]};
    const target=route==='history'?'':pointer?.title || targetTaskName(q,client);
    const hist=route==='history' && !target && !prep;
    const timing=hist && options.spoken ? {} : undefined;
    const readStart=Date.now();
    const due=detail==='deadline';
    const meetings=(brief.meetings||[]).filter(m=>full||readableSection({type:'meeting',key:m.id},first.scope,client));
    let pages;
    if(hist) {
      if(!full && !brief.sections.some(s=>readableSection(s,first.scope,client)))return {text:none,sources:[]};
      if(!shared && (!first.users?.length || first.channel || (!full&&!meetings.length)))return {text:none,sources:[]};
      if(!shared && !await history.linked(first.users))return {text:none+' To link your accounts, type “Nora link my Slack” in Zoom while signed in and Nora will DM you a code.',sources:[]};
      const priorUrls=options.continuing && prior?.route==='history' && Array.isArray(prior.urls) ? prior.urls : [];
      const context=options.continuing && !citing && prior?.question ? q+'\nPrevious question: '+prior.question : q;
      const selectedCalls=shared && priorUrls.length ? meetings.filter(m=>
        priorUrls.includes('https://'+process.env.RAILWAY_PUBLIC_DOMAIN+'/transcripts/'+m.id)) : meetings;
      pages=await history.pages(selectedCalls,first.users,signal,shared?9:3,{question:context,callDate:options.callDate,timing,
        ...(shared && {workspace:true,priorUrls,readback:options.readback})});
      // The same conversation can span several calls on the same day. A
      // previous citation identifies the call, even if the topic changes.
      if(shared && priorUrls.length){
        pages=pages.map(p=>priorUrls.includes(p.url)?{...p,previouslyCited:true}:p);
        pages=pages.filter(p=>p.previouslyCited);
      }
      if(shared && prior?.question && (options.continuing || pages.some(p=>p.previouslyCited)))
        q={latestQuestion:q,previousQuestion:prior.question};
      else q=context;
      if(!pages.length)return {text:shared?'I couldn’t find that meeting. Do you remember the title or when it happened?':full && options.callDate?'I couldn’t verify a call from that time that everyone here attended. Do you remember the meeting title?':none,sources:[]};
    } else {
      pages=(brief.sections||[]).filter(s=>full || readableSection(s,first.scope,client));
      if(options.requested?.length)pages=pages.filter(s=>options.requested.includes(s.type));
      if(target || due)pages=pages.filter(s=>s.type==='teamwork');
      if(pointer)pages=pages.filter(s=>s.key===pointer.project);
      if(briefs.currentSections)pages=await briefs.currentSections(pages,client,signal,q,pointer,detail);
      if(semantic && !target && !due && !prep && !citing && detail!=='overview' && pages.length)
        pages=await semantic.brief(pages,q,signal);
      if(!target && !due && !options.requested?.length && documents && first.scope)pages.push(...await documents.read(client,first.scope,signal));
      if(!target && !due && !options.requested?.length && !first.channel && meetings.length && first.users?.length && await history.linked(first.users))
        pages.push(...await history.pages(meetings,first.users,signal));
    }
    if(pointer && !pages.some(p=>p.matches))return {text:'I couldn’t verify that task for this audience. Which task link should I check?',sources:[]};
    if(!pages.length)return {text:full?'There are no current shareable source records for this client.':denied,sources:[]};
    const deadlines=pages.filter(s=>s.type==='teamwork' && Object.hasOwn(s,'nextDue'));
    const evidence=target ? pages : deadlines.length ? deadlines : prep ? prepEvidence(pages) : selected(pages);
    // A cached synthesis inherits every input permission, including inputs without an inline citation.
    // Colloquial overviews use the same evidence rules as the hourly snapshot.
    // A recent-task sample cannot establish the client's next deadline or release date.
    const overview=!hist && !target && !due && detail==='overview' && !options.continuing;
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
        if(pointer && detail==='owner')text=owner;
        if(pointer && detail==='due')text=due;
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
    } else if(prep) {
      try {summary=await synthesize(client.name,evidence,financial,signal,q,undefined,'',true);}
      catch {
        signal?.throwIfAborted();
        const digest=taskDigest(evidence,financial);
        summary=digest ? {...digest,text:'I couldn’t verify a full recap. '+digest.text} :
          {text:'I couldn’t verify a discussion point from the available records.',refs:[]};
      }
    } else {
      const start=Date.now();
      if(timing && shared && options.callDate && !options.continuing && options.readback && !financial(options.readback)){
        summary=screenQuote(evidence,options.readback);
        if(summary && financial(summary.text))summary=null;
        if(summary)timing.readback=true;
      }
      // Always reopen the cited record. Only the computation of a draft
      // may overlap the routing decision, never its authorization.
      const draft=timing && shared && options.continuing && options.historyDraft;
      if(draft)timing.preview=draft.signal.aborted?'cancelled':'changed';
      if(draft && !draft.signal.aborted && draft.key===draftKey(client.name,q,evidence)){
        summary=await draft.result;
        if(draft.signal.aborted)summary=null;
        timing.preview=summary?'matched':'unavailable';
        if(summary)timing.prepared=true;
      }
      signal?.throwIfAborted();
      // The short question alone can omit the entire decision under discussion.
      if(!hist && !citing && options.continuing && prior?.question)
        q={latestQuestion:q,previousQuestion:prior.question};
      summary ||= await synthesize(client.name,evidence,financial,signal,q);
      if(timing)Object.assign(timing,{readMs:start-readStart,answerMs:Date.now()-start});
    }
    // Add at most one optional detail to an answer already requested.
    // No ambient messages, reminders or private preferences in shared rooms.
    if((overview || prep) && !citing && !first.channel && options.privateDm && options.reserve) {
      const note=riskNote(evidence,summary,options.previous,options.profile,prep);
      if(note && !financial(note.text) && await options.reserve(note.warning))summary=note;
    }
    const last=await audience();
    if((shared || options.spoken) && (first.staff!==last.staff || first.scope?.revision!==last.scope?.revision))return {text:denied,sources:[]};
    if(!shared && !last.staff && !last.scope?.resources.length)return {text:denied,sources:[]};
    if(evidence.some(s=>s.type==='confluence' && !readableSection(s,last.scope,client)))return {text:denied,sources:[]};
    if(evidence.some(p=>p.type==='meeting')) {
      if(!shared && (last.channel || !last.users?.length || last.users.length!==first.users.length || last.users.some(id=>!first.users.includes(id))))return {text:none,sources:[]};
      for (const p of evidence.filter(s=>s.type==='meeting')) if((!shared&&!last.staff&&!readableSection(p,last.scope,client))||!await history.allowed(p.key,last.users,signal,p.revision,shared))return {text:shared?'The meeting record changed. Could you ask again?':none,sources:[]};
    }
    if(!shared && !last.staff && !evidence.filter(p=>p.type!=='meeting').every(p=>readableSection(p,last.scope,client)))return {text:denied,sources:[]};
    if(summary?.extractive)summary={...summary,text:'I could only verify a partial update. '+summary.text};
    let refs=taskRefs?.length ? taskRefs : summary.refs.map(i=>evidence[i]).filter(Boolean);
    let text=summary.text;
    if(citing) {
      refs=refs.filter(s=>prior.urls.includes(s.url));
      if(!refs.length)return {text:'I can’t verify the same source for this audience now.',sources:[]};
      text=options.spoken ? require('../knowledge-answer').spokenCitation(refs.slice(0,3)) :
        'I used '+refs.slice(0,3).map(s=>s.title).join(' and ')+'.';
    }
    // Keep at most one reference in this voice session. No new source
    // access or durable cache is needed to start the next draft.
    const page=timing && shared && !citing && refs.length===1 && refs[0];
    const previousQuestion=typeof q==='string'?q:q.latestQuestion;
    const prepareHistory=page?.revision && page.type==='meeting' && ((latestQuestion,signal)=>{
      const question={latestQuestion,previousQuestion};
      const pages=[{...page,previouslyCited:true}];
      return {signal,key:draftKey(client.name,question,pages),
        result:Promise.resolve().then(()=>{signal.throwIfAborted();
          return synthesize(client.name,pages,financial,signal,question);
        }).catch(()=>null)};
    });
    return {text,...(timing && {timing}),...(prepareHistory && {prepareHistory}),...(summary.warning && {warning:summary.warning}),
      ...require('../reply-checks').sourceCheck(text,refs.map(r=>citing ? r.type+' '+r.title : r.title+' '+r.text)),sources:refs.slice(0,3)
      .map(s=>({title:s.title,url:s.url,resource:'agency:'+s.type+':'+s.key,documentId:s.key}))};
  }
  async function inbound(body,attestation,prepare=false) {
    if(!enabled())return false;
    const e=body.event||{};
    if(body.team_id!==workspace() || e.bot_id || (e.app_id && !require('../../surfaces/slack/connector-dm').actor(e)) || e.subtype || !['message','app_mention'].includes(e.type))return false;
    const direct=e.channel_type==='im' && /^D[A-Z0-9]+$/.test(e.channel||'');
    const origin={inboundTs:e.ts,team:body.team_id,user:e.user,channel:e.channel,direct,thread:direct?e.thread_ts:(e.thread_ts||e.ts)};
    if(!e.user || !audit(attestation).complete_chain_verified || (!direct && e.type!=='app_mention' && !e.thread_ts))return false;
    const q=String(e.text||'').replace('<@'+botId()+'>','').trim();
    const decision=require('../../surfaces/slack/turn').turn(e);
    const code=direct && !e.app_id && /^link zoom ([0-9a-f]{32})$/i.exec(q);
    const topic=keyFor('agencytopic',[origin.team,origin.channel,direct?origin.user:origin.thread,...(direct && origin.thread ? [origin.thread] : [])]);
    return serialize(topic,async()=>{
      const prev=await store.read(topic);
      const active=prev?.expires>Date.now();
      if(!direct && e.type!=='app_mention' && !active)return false;
      const intent=briefIntent(prepare?{route:'brief',detail:'prepare'}:decision,active && prev);
      const activity=!code&&!prepare&&github?.requested(decision,active&&prev);
      if(!code && !activity && !intent.asking){
        if(active)await store.update(topic,()=>({expires:0}));
        return false;
      }
      if(!code)await briefs.warm();
      // Resolve the client after preceding turns have finished posting, including a client switch.
      const named=briefs.client(q);
      const client=named || historyClient(intent,prev?.clientName) ||
        (intent.continuing && decision?.detail!=='correction' && briefs.client(prev.clientName));
      const prior=active && client && prev.clientName===client.name ? prev : undefined;
      const receipt=keyFor('agencydelivery',[origin.team,origin.channel,e.ts]);
      const claim=await store.update(receipt,v=>v?null:{expires:Date.now()+86400000});
      if(!claim.changed)return true;
      let deliveryStarted=false;
      try {
        if(code){const ok=await access.redeem(code[1],origin);await post(origin,ok?'Your signed-in Zoom account is linked.':'That link could not be verified.');return true;}
        const automatic=(direct || slackScopeNow?.(origin)?.workspace) && client && !prepare && github?.overview?.(decision);
        if(activity || automatic){
          const result=await github.respond(q,decision,active&&prev,async()=>{
            const shared=slackScopeNow?.(origin)?.workspace;
            const users=shared ? (direct?[origin.user]:[]) : await access.slackAudience(origin,botId());
            return {team:origin.team,direct,requester:origin.user,channel:origin.channel,workspace:shared,users};
          },AbortSignal.timeout(automatic?9000:26000));
          if(result.sources.length || !(automatic || prior?.combined && github.continuation?.(decision,prior))){
            const links=result.sources.map(s=>'<'+s.url+'|'+s.title.replace(/[<>|&]/g,' ')+'>');
            const plain=result.text.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
            deliveryStarted=true;
            const delivered=await post(origin,[plain,links.join(' · ')].filter(Boolean).join('\n'));
            await store.update(topic,()=>delivered?.ok&&result.briefTurn?
              {...result.briefTurn,ts:e.ts,expires:Date.now()+3600000}:{expires:0});
            return true;
          }
        }
        if(!client){await post(origin,'Which client is this for? A project name works too.');return true;}
        const audience=async()=>{
          const scope=slackScopeNow(origin);
          if(scope?.workspace)return {scope,users:[],channel:!direct};
          const users=direct ? await access.slackAudience(origin,botId()).catch(()=>[]) : [];
          return {staff:direct && users.length>0,users,channel:!direct,scope:slackScopeNow(origin)};
        };
        const question=q;
        const result=await respond(question,client,audience,AbortSignal.timeout(30000),prior,
          {...intent,privateDm:direct,profile:direct && personal?.profile?.(attestation),previous:active && prev.clientName===client.name && prev,
            reserve:async marker=>{
              const id=keyFor('briefwarning',[origin.team,origin.user,client.id,marker]);
              return (await store.update(id,r=>r?.expires>Date.now()?null:{expires:Date.now()+86400000}).catch(()=>({}))).changed;
            }});
        const links=result.sources.map(s=>'<'+s.url+'|'+s.title.replace(/[<>|&]/g,' ')+'>');
        const bulletStyle=direct && personal?.style(attestation)?.includes('short bullets') && decision?.detail!=='prose';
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
          await store.update(topic,()=>({...warning,ts:e.ts,clientName:client.name,callDate:intent.callDate,route:intent.route,detail:intent.detail,question:intent.citing?prior?.question:question,tasks,urls:result.sources.map(s=>s.url),expires:Date.now()+3600000}));
          if(direct)await personal?.remember(attestation,tasks.map(t=>t.id)).catch(()=>{});
        }
        if(result.sources.length && client.id!=='meetings')await reviews?.remember(origin,delivered,q,client.id);
      }catch(error){
        // A bookkeeping failure after Slack accepted the answer is not a
        // failed lookup. Never follow a delivered brief with a false apology.
        if(deliveryStarted)return true;
        await store.update(topic,()=>({expires:0}));
        console.warn('Agency answer unavailable',{route:intent.route,reason:error.name,status:error.response?.status,
          location:error.stack?.split('\n').find(line=>line.includes('/src/runtime/brain/'))?.match(/[\w-]+\.js:\d+/)?.[0]});
        await post(origin,intent.route==='history'?'I couldn’t finish checking that meeting. Please try again.':'I couldn’t verify a current brief and its audience for this request.');}
      return true;
    });
  }
  return {inbound,respond,enabled};
}
module.exports={agencyDelivery,readableSection,briefIntent,taskPointers,historyClient,spokenRoundup};
