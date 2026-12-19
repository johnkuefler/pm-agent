'use strict';
const {identity,passageRead,hash}=require('./semantic-passages');
const {resource,page}=require('./github-sync');
const {norm}=require('./agency-directory');
const {summarize}=require('./agency-summary');
const denied={text:'I can’t verify GitHub access for everyone here. Verified LimeLight staff can ask me in a private DM.',sources:[]};
const unavailable={text:'I couldn’t verify a current GitHub update for that request. Which repository should I check?',sources:[]};
const key=r=>identity(resource(r));
function requested(decision,prior){
  return decision?.sources?.includes('github') || (prior?.github && !prior.combined && decision?.route==='followup' && !decision.sources?.length);
}
// The classifier identifies open-ended progress questions. Source-specific
// requests and other kinds of briefs keep their existing lookup paths.
function overview(d){
  return d?.route==='brief' && ['overview','ordinary'].includes(d.detail) && !d.sources?.length;
}
function select(repos,question,client,prior,allowPortfolio=true){
  // Punctuation is significant in a GitHub slug. Normalizing it like prose
  // can turn a request for a provider into a request for its namesake repo.
  const tokens=new Set((question.toLowerCase().match(/[a-z0-9_.-]+/g)||[]).map(t=>t.replace(/\.+$/,'')));
  const exact=repos.filter(r=>tokens.has(r.fullName.split('/')[1].toLowerCase()));
  if(exact.length)return exact;
  if(client){
    const aliases=[client.name,...client.aliases||[]].map(norm).filter(n=>n.length>=3);
    return repos.filter(r=>{
      const slug=norm(r.fullName.split('/')[1]);
      return aliases.some(n=>(' '+slug+' ').includes(' '+n+' ')||n.length>=5&&slug.replaceAll(' ','').startsWith(n.replaceAll(' ','')));
    });
  }
  if(prior?.keys?.length)return repos.filter(r=>prior.keys.includes(key(r)));
  // A targeted check without a subject must not search the whole portfolio.
  return allowPortfolio ? repos : [];
}
function githubAnswers({github,semantic,briefs,policy,financial,access,synthesize=summarize,now=Date.now}){
  // Only Slack's verified one-person DM path supplies a requester.
  const staffDm=ctx=>policy.staffDms===true && ctx.direct===true && !ctx.spoken &&
    ctx.team===policy.team && ctx.users.length===1 && ctx.requester && ctx.users[0]===ctx.requester;
  const agency=ctx=>Boolean(ctx.workspace && ctx.workspace===policy.team && ctx.team===ctx.workspace);
  function granted(r,ctx){
    if(ctx.share && (!ctx.spoken || ctx.direct || ctx.share.repo!==r.id ||
        ctx.share.expires<=now() || r.sponsor || !github.client))return false;
    if(r.sponsor)return ctx.direct && ctx.team===r.team && ctx.users.length===1 && ctx.users[0]===r.sponsor;
    if(r.owner!==policy.owner||ctx.team!==policy.team)return false;
    if(agency(ctx))return !!github.client && !r.bootstrap;
    if(staffDm(ctx))return r.bootstrap ? r.bootstrap===policy.bootstrapOwner && policy.until>now() : !!github.client;
    if(!ctx.direct && !(ctx.spoken?policy.zoom:policy.channels?.includes(ctx.channel)))return false;
    const readers=ctx.share?[ctx.share.sponsor]:ctx.users;
    return readers.length>0 && readers.every(id=>{
      const u=policy.users?.[id];
      return Number.isSafeInteger(u?.id)&&/^[-\w]+$/.test(u.login)&&
        (u.repos==='all'||Array.isArray(u.repos)&&u.repos.includes(r.id))&&
        (github.client || ctx.direct && r.bootstrap===u.id && policy.until>now());
    });
  }
  async function permitted(r,ctx,signal){
    if(!granted(r,ctx))return false;
    if(r.sponsor){
      const member=(await access.verifiedStaff(ctx.users,ctx.team))?.[0];
      return !!member && String(member.person.id)===String(r.person);
    }
    if(!github.client)return true;
    const auth=await github.client.token(signal);
    const path='/repos/'+r.fullName;
    const get=suffix=>github.client.request(path+suffix,auth.value,signal);
    // A deleted or transferred repository name can be reused.
    const [live,...checks]=await Promise.all([get(''),...(
      agency(ctx)||staffDm(ctx)?[]:ctx.share?[ctx.share.sponsor]:ctx.users
    ).map(id=>get('/collaborators/'+policy.users[id].login+'/permission'))]);
    if(live.id!==r.id||live.owner?.id!==r.owner||live.full_name!==r.fullName||live.disabled)return false;
    if(agency(ctx)||staffDm(ctx))return true;
    for(const [i,check] of checks.entries()){
      const u=policy.users[ctx.share?.sponsor||ctx.users[i]];
      if(check.user?.id!==u.id||check.user.login!==u.login||!['admin','maintain','write','triage','read'].includes(check.permission))return false;
    }
    return true;
  }
  async function tasksFor(client,ctx,signal){
    const allowed=s=>s.type==='teamwork' && (agency(ctx) || ctx.direct && !ctx.spoken || ctx.projects?.includes(String(s.key)))
      && !financial(s.text) && !financial(s.title);
    const brief=await briefs.read(client.id);
    const sections=(brief?.sections||[]).filter(allowed).slice(0,3);
    if(!sections.length)return [];
    const current=await briefs.currentSections(sections,client,signal,'',null,'overview');
    return current.filter(allowed);
  }
  async function respond(question,decision,previous,audience,signal){
    try{
      if(financial(question))return denied;
      const first=await audience();
      if(!first?.users || (!agency(first) && ((!first.users.length&&!first.share)||first.users.length>12)))return denied;
      const automatic=overview(decision);
      const combine=automatic || decision.sources?.includes('teamwork');
      await briefs.warm();
      const named=briefs.client(question);
      const previousName=previous?.clientName || previous?.client;
      const client=named || (!automatic && previousName && decision.detail!=='correction' && briefs.client(previousName));
      if(automatic&&!client)return unavailable;
      const repos=(await github.catalog()).filter(r=>granted(r,first));
      if(!repos.length)return denied;
      // Repeating a source can produce a fresh knowledge classification.
      // Resolve the resource independently from that conversational label.
      const prior=previous?.github?previous:null;
      // Never attach one client's tasks to another repository, or use
      // organization-wide similarity to guess a client for an overview.
      const pool=combine && client ? select(repos,'',client).filter(r=>!r.archived && !r.sponsor &&
        !(briefs.clients?.()||[]).some(c=>c.id!==client.id && select([r],'',c).length))
        : select(repos,question,named || (!prior && client),prior,
          !first.spoken || !(decision.detail==='verify' || decision.route==='followup' || decision.focus==='last'));
      if(!pool.length)return unavailable;
      const same=prior&&!named&&pool.every(r=>prior.keys.includes(key(r)));
      const q=same?prior.question+'\nFollow-up: '+question:question;
      const authorized=new Map(pool.map(r=>[key(r),r]));
      const tasks=combine && client ? tasksFor(client,first,signal).catch(()=>[]) : [];
      const hits=automatic && pool.length<=6 ? [] : await semantic?.activity([...authorized.keys()],q,signal,6)||[];
      const ordered=new Set(hits.map(h=>authorized.get(h.key)).filter(Boolean));
      if(pool.length<=6)for(const r of pool)ordered.add(r);
      const evidence=[],selected=[];
      for(const r of [...ordered].slice(0,4)){
        if(!await permitted(r,first,signal))return denied;
        const record=await github.read(r);
        if(!record)continue;
        const hit=hits.find(h=>h.key===key(r));
        const excerpt=hit&&passageRead(page(record),hit);
        if(pool.length>6&&!excerpt)continue;
        selected.push(r);
        const recent=record.rows.slice(0,5);
        const cited=same?record.rows.filter(s=>prior.refs?.includes(hash(s.url,s.text))):[];
        const rows=new Set([...cited,...recent,...record.rows.filter(s=>excerpt?.content.includes(s.text))]);
        for(const row of [...rows].slice(0,11)){
          if(!row.url.startsWith('https://github.com/'+r.fullName+'/')||financial(row.text)||financial(row.url))continue;
          evidence.push({type:'github',title:r.fullName+(r.archived?' (archived)':''),key:key(r),at:record.checked,text:row.text,url:row.url});
        }
      }
      if(!evidence.length)return unavailable;
      evidence.push(...await tasks);
      const combined=evidence.some(s=>s.type==='teamwork');
      if(automatic&&!combined)return unavailable;
      const prompt=same?{previousQuestion:prior.question,latestQuestion:question}:question;
      const result=await synthesize(combined?client.name:'GitHub',evidence,financial,signal,prompt);
      const sources=[...new Map(result.refs.map(i=>evidence[i]).filter(Boolean).map(s=>[s.url,{
        title:s.title,url:s.url,resource:'agency:'+s.type+':'+s.key,documentId:s.key
      }])).values()];
      if(!sources.some(s=>s.resource.startsWith('agency:github:'))||financial(result.text))return unavailable;
      if(combined&&!sources.some(s=>s.resource.startsWith('agency:teamwork:')))return unavailable;
      const last=await audience();
      if(JSON.stringify(last)!==JSON.stringify(first))return denied;
      for(const r of selected)if(!await permitted(r,last,signal)||!await github.read(r))return denied;
      if(last.share && last.share.expires<=now())return denied;
      signal?.throwIfAborted();
      const keys=[...new Set(sources.filter(s=>s.resource.startsWith('agency:github:')).map(s=>s.documentId))];
      const refs=result.refs.map(i=>evidence[i]).filter(s=>s?.type==='github').map(s=>hash(s.url,s.text));
      return {text:result.text,sources,briefTurn:{github:true,keys,refs,combined,
        ...(client && {client:client.name,clientName:client.name}),route:decision.route,detail:decision.detail,
        urls:sources.map(s=>s.url),question:question.slice(0,500)}};
    }catch{return unavailable;}
  }
  return {respond,requested,overview};
}
function rosterRevision(roster){
  return require('./semantic-passages').hash(roster?.fromAdmission,roster?.uncertain,
    [...(roster?.entries()||[])].filter(([,p])=>p.present).map(([id,p])=>[id,p.stableId,p.joinedAt,p.recording,p.admittedAt]));
}
module.exports={githubAnswers,requested,select,rosterRevision};
