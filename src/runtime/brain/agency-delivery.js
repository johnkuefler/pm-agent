'use strict';

const {audit}=require('../source-attestation');
const {keyFor}=require('../collaboration-store');
const {fingerprint,selected,summarize}=require('./agency-summary');
const historyQuestion=q=>/\b(?:meeting history|meeting notes|transcripts?|(?:last|previous|yesterday.s) (?:[\w’'-]+ ){0,5}(?:meeting|call)|past meetings?|what did we (?:say|discuss|decide)|what was (?:discussed|decided)|discussed in)\b/i.test(q);
function asksBrief(q) {
  if (/^(?:(?:hey\s+)?nora[,\s]+)?(?:(?:could|can|would|will)\s+you\s+)?(?:please\s+)?(?:change|create|stop|move|upload|file|schedule|reschedule|cancel|assign|reassign|set|add|remove|mark|complete|rename|send|post|update(?!\s+me\b))\b/i.test(q))return false;
  return historyQuestion(q) || require('./agency-brief').asksNextDue(q) || /\b(?:brief(?:ing)?|rundown|catch me up|update me|status|what.s (?:new|happening|going on|the latest)|what is going on|how (?:are things|is .{1,90} (?:doing|going))|where (?:are we|do things stand)|bring me up to speed)\b/i.test(q);
}
function readableSection(section,scope,client) {
  if(section.type==='confluence')return scope?.revision===section.revision && scope?.resources.includes(section.grant);
  return scope?.resources.some(id=>{
    const r=scope.catalog[id];
    if(r?.type!==section.type)return false;
    if(r.type==='wiki')return r.vault===section.key;
    if(r.type==='fleet')return r.agentSlug===section.key && r.clientName===client.name;
    if(r.type==='teamwork')return String(r.projectId)===section.key;
    return false;
  });
}
const denied='I can’t share that client brief with this audience.';
const none='I don’t have a meeting record I can share with everyone here. Private notes are available only to verified attendees.';
const enabled=()=>process.env.NORA_AGENCY_BRIEFS==='1' && process.env.NORA_KNOWLEDGE_ENABLED==='1';

function agencyDelivery({briefs,access,history,documents,store,financial,serialize,post,botId,slackScopeNow,workspace,reviews,synthesize=summarize}) {
  async function respond(q,client,audience,signal) {
    const first=await audience();
    if(!first.staff && !first.scope?.resources.length)return {text:denied,sources:[]};
    const brief=client.id==='meetings' ? {meetings:await briefs.meetingList(),sections:[]} : await briefs.read(client.id);
    if(!brief)return {text:'A current brief is not available for this audience yet.',sources:[]};
    const target= require('./agency-brief').targetTaskName(q,client);
    const hist=historyQuestion(q) && !target;
    let pages;
    if(hist) {
      if(!first.staff && !brief.sections.some(s=>readableSection(s,first.scope,client)))return {text:denied,sources:[]};
      if(!first.users?.length || first.channel)return {text:none,sources:[]};
      if(!await history.linked(first.users))return {text:none+' To link your accounts, type “Nora link my Slack” in Zoom while signed in and Nora will DM you a code.',sources:[]};
      pages=await history.pages(brief.meetings||[],first.users,signal);
      if(!pages.length)return {text:none,sources:[]};
    } else {
      pages=(brief.sections||[]).filter(s=>first.staff || readableSection(s,first.scope,client));
      if(target)pages=pages.filter(s=>s.type==='teamwork');
      if(briefs.currentSections)pages=await briefs.currentSections(pages,client,signal,q);
      if(!target && documents && first.scope)pages.push(...await documents.read(client,first.scope,signal));
      if(!target && !first.channel && brief.meetings?.length && first.users?.length && await history.linked(first.users))
        pages.push(...await history.pages(brief.meetings,first.users,signal));
    }
    if(!pages.length)return {text:first.staff?'There are no current shareable source records for this client.':denied,sources:[]};
    const deadlines=pages.filter(s=>s.type==='teamwork' && Object.hasOwn(s,'nextDue'));
    const evidence=target ? pages : deadlines.length ? deadlines : selected(pages);
    // A cached synthesis inherits every input permission, including inputs without an inline citation.
    const topic = q.toLowerCase().replace(client.name.toLowerCase(),'').replace(/[?.!,]/g,'').replace(/\s+/g,' ').trim();
    const broad = /^(?:(?:give me|show me|what is|whats|what's) (?:the )?(?:client )?(?:brief|status)|catch me up(?: on)?|(?:(?:client|current) )?brief|what(?:'s| is) going on(?: with)?)$/.test(topic);
    const canReuse=broad && !hist && fingerprint(evidence)===brief.hash && brief.summary;
    let summary;
    if(target && pages.some(s=>s.matches)) {
      const matches=evidence.flatMap((s,i)=>(s.matches||[]).map(task=>({task,i})));
      if(matches.length===1 && !evidence.some(s=>s.more)) {
        const {task,i}=matches[0];
        summary={text:task.name+': '+(task.status||'status unspecified')+'. '+(task.owners?'Assigned to '+task.owners+'.':'No named assignee is listed.')+(task.date?' Due '+task.date+'.':''),refs:[i]};
      } else summary={text:matches.length?'Which Teamwork task did you mean? Send its link so I can identify it exactly.':'I couldn’t match that title in the shared Teamwork results. What is the task link?',refs:[]};
    } else if(deadlines.length) {
      const nearest=deadlines.filter(s=>s.nextDue).sort((a,b)=>a.nextDue.date.localeCompare(b.nextDue.date))[0];
      const task=nearest?.nextDue;
      summary=task ? {text:task.name+' is due '+task.date+(task.owners?' ('+task.owners+')':'')+'.',refs:[evidence.indexOf(nearest)]}
        : {text:'I found no upcoming dated task in the shared Teamwork records I checked.',refs:[0]};
    } else summary=canReuse || await synthesize(client.name,evidence,financial,signal,q);
    const last=await audience();
    if(!last.staff && !last.scope?.resources.length)return {text:denied,sources:[]};
    if(evidence.some(s=>s.type==='confluence' && !readableSection(s,last.scope,client)))return {text:denied,sources:[]};
    if(evidence.some(p=>p.type==='meeting')) {
      if(last.channel || !last.users?.length || last.users.some(id=>!first.users.includes(id)))return {text:none,sources:[]};
      for (const p of evidence.filter(s=>s.type==='meeting')) if(!await history.allowed(p.key,last.users,signal))return {text:none,sources:[]};
    }
    if(!last.staff && !evidence.filter(p=>p.type!=='meeting').every(p=>readableSection(p,last.scope,client)))return {text:denied,sources:[]};
    return {text:summary.text,sources:summary.refs.map(i=>evidence[i]).filter(Boolean).slice(0,3)
      .map(s=>({title:s.title,url:s.url,resource:'agency:'+s.type+':'+s.key,documentId:s.key}))};
  }
  async function inbound(body,attestation) {
    if(!enabled())return false;
    const e=body.event||{};
    if(body.team_id!==workspace() || e.bot_id || e.app_id || e.subtype || !['message','app_mention'].includes(e.type))return false;
    const direct=e.channel_type==='im' && /^D[A-Z0-9]+$/.test(e.channel||'');
    const origin={inboundTs:e.ts,team:body.team_id,user:e.user,channel:e.channel,direct,thread:direct?e.thread_ts:(e.thread_ts||e.ts)};
    if(!e.user || !audit(attestation).complete_chain_verified || (!direct && e.type!=='app_mention' && !e.thread_ts))return false;
    const q=String(e.text||'').replace('<@'+botId()+'>','').trim();
    const code=direct && /^link zoom ([0-9a-f]{32})$/i.exec(q);
    const topic=keyFor('agencytopic',[origin.team,origin.channel,direct?origin.user:origin.thread]);
    const prev=await store.read(topic);
    if(!direct && e.type!=='app_mention' && !(prev?.expires>Date.now()))return false;
    const wants=asksBrief(q);
    if(!code && !wants)return false;
    if(!code)await briefs.warm();
    const client=briefs.client(q) || (prev?.expires>Date.now() && /^(?:and |what about|what did we|what was|any |what.s in|what happened|what were)/i.test(q) && briefs.client(prev.clientName)) ||
      (direct && /\b(?:my meeting history|my last (?:call|meeting)|meetings? I attended)\b/i.test(q) && {id:'meetings',name:'My meetings'});
    if(!code && !client && !historyQuestion(q) && !/\bclient brief\b/i.test(q))return false;
    const receipt=keyFor('agencydelivery',[origin.team,origin.channel,e.ts]);
    await serialize(topic,async()=>{
      const claim=await store.update(receipt,v=>v?null:{expires:Date.now()+86400000});
      if(!claim.changed)return;
      try {
        if(code){const ok=await access.redeem(code[1],origin);await post(origin,ok?'Your signed-in Zoom account is linked.':'That link could not be verified.');return;}
        if(!client){await post(origin,'Which client is this for? I need a verified client and audience to share a brief.');return;}
        const audience=async()=>{
          const users=direct ? await access.slackAudience(origin,botId()).catch(()=>[]) : [];
          return {staff:direct && users.length>0,users,channel:!direct,scope:slackScopeNow(origin)};
        };
        const result=await respond(q,client,audience,AbortSignal.timeout(30000));
        const links=result.sources.map(s=>'<'+s.url+'|'+s.title.replace(/[<>|&]/g,' ')+'>');
        const plain=result.text.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
        const delivered=await post(origin,[plain,links.join(' · ')].filter(Boolean).join('\n'));
        if(result.sources.length && client.id!=='meetings')await reviews?.remember(origin,delivered,q,client.id);
        if(result.sources.length)await store.update(topic,()=>({clientName:client.name,expires:Date.now()+3600000}));
      }catch{await post(origin,'I couldn’t verify a current brief and its audience for this request.');}
    });
    return true;
  }
  return {inbound,respond,asksBrief,enabled};
}
module.exports={agencyDelivery,asksBrief,readableSection,historyQuestion};
