'use strict';
const {randomUUID}=require('node:crypto');
const {keyFor}=require('../collaboration-store');
const {validId}=require('../../integrations/teamwork-task-request');
const {signedActor}=require('../../surfaces/slack/drive-pdfs');
const tw=require('./teamwork');
const {check,id,hash}=tw;
const {sources,room}=require('./context');
const {plan,DAY,clean}=require('./planning');
const effects=require('./effects');
const key=p=>keyFor('pmproject',String(p));
const windowMs=15*60000;
const modes=['shadow','assisted','acting'];
const delivery=require('./delivery');
const github=require('./github');
const {loadCapacity}=require('./capacity');

function configuration(input,financial) {
  const {project,nora,person,team,sponsor,mode,allow=[],lists=[],privateLists=[],channel='',channelName='',
    broadcast=false,maxWrites=2,maxMinutes=60,timezone='America/Chicago'}=input;
  const charter=clean(input.charter,1200,financial);
  check([project,person,nora].every(n=>typeof n==='string'&&validId(n))&&nora!==person&&modes.includes(mode)&&
    /^T[A-Z0-9]+$/.test(team)&&/^[UW][A-Z0-9]+$/.test(sponsor)&&charter,'config');
  check(!channel||/^C[A-Z0-9]+$/.test(channel)&&/^[a-z0-9_-]{1,80}$/.test(channelName),'channel');
  check(Array.isArray(allow)&&allow.every(v=>effects.delegated.includes(v))&&
    [lists,privateLists].every(a=>Array.isArray(a)&&a.length<=40&&a.every(n=>typeof n==='string'&&validId(n)))&&
    !privateLists.some(k=>lists.includes(k)),'grants');
  check(Number.isInteger(maxWrites)&&maxWrites>=0&&maxWrites<=10&&Number.isInteger(maxMinutes)&&
    maxMinutes>0&&maxMinutes<=480,'limits');
  effects.hours(Date.now(),timezone);
  return {project,nora,person,team,sponsor,mode,allow,lists,privateLists,channel,channelName,broadcast:broadcast===true,
    maxWrites,maxMinutes,timezone,charter,...(input.github&&{github:github.binding(input.github)}),...(input.delivery&&{delivery:delivery.settings({person,nora,lists,privateLists},input.delivery)})};
}
function redact(r,reason) {
  return {...r,shared:null,private:null,delivery:null,actions:[],fingerprint:null,issue:reason,next:0,lease:null};
}
function review(r) {
  return {project:r.config.project,mode:r.config.mode,channel:r.config.channelName,paused:r.paused,
    owner:r.owner===r.config.nora,driving:!!r.config.delivery,deliveryChecked:r.delivery?.at,checked:r.checked,next:r.next,issue:r.issue,gaps:r.gaps,
    reconcile:r.issue==='unconfirmed'?r.receipts.at(-1)?.key:undefined,
    githubChecked:r.githubChecked,busy:!!r.lease,health:r.shared?.health,counts:r.shared?.counts,metrics:r.metrics,
    pending:r.actions?.filter(a=>a.authority==='approval'&&!a.state).length||0,
    recent:r.receipts.slice(-10).map(({at,kind,status})=>({at,kind,status})),version:r.version};
}
function describe(a) {
  return [a.kind,a.task&&'task '+a.task,a.title,a.list&&'list '+a.list,a.person&&'person '+a.person,
    a.start,a.due,a.minutes&&a.minutes+' min',a.text,a.reason,'Source '+a.source].filter(Boolean).join(' | ');
}
function digest(r) {
  const lines=[r.config.mode+' PM review for '+r.config.project];
  for(const p of [r.shared,r.private])if(p) {
    lines.push((p===r.private?'Private review. ':'')+p.summary,...p.priorities);
    for(const d of p.records.filter(d=>['open','changed'].includes(d.state)).slice(0,4))
      lines.push(d.kind+' ('+d.source+') '+d.text);
  }
  for(const a of r.actions.filter(a=>!a.state)){
    const decision=effects.decisions.includes(a.kind);
    const target=a.kind==='status'&&r.config.channel?' to #'+r.config.channelName:
      a.kind==='escalate'||a.kind==='status'?' to you':'';
    lines.push(a.authority+target+' | '+describe(a));
    if(a.authority==='approval')lines.push(decision?'This is a decision only.':'I’ll wait for your approval before taking this step.');
  }
  for(const v of r.receipts.slice(-4))lines.push(v.kind+' '+v.status);
  if(r.gaps?.length)lines.push('Unavailable context: '+r.gaps.join(', '));
  if(r.issue)lines.push('Review needed: '+r.issue);
  return lines.join('\n').slice(0,11500);
}
function measures(old,p,now) {
  const metrics={reviews:0,closed:0,lateClosures:0,previouslyFlagged:0,reopened:0,...old.metrics};
  metrics.reviews++;
  for(const [k,v] of Object.entries(p.rows)){
    const before=old.shared?.rows[k];
    if(before&&!before.done&&v.done){
      metrics.closed++;
      if(before.due&&p.today>before.due)metrics.lateClosures++;
      if(old.shared.records.some(r=>r.task===k&&r.kind==='risk'))metrics.previouslyFlagged++;
    }
    if(before?.done&&!v.done)metrics.reopened++;
  }
  metrics.outstanding=p.records.filter(r=>r.state==='open').length;
  metrics.measured=now;
  return metrics;
}

function projectManagement(deps){
  const {store,access,financial,now=Date.now,infer,expression}=deps;
  const client=()=>deps.client||tw.api();
  const read=async(c,signal,preview=false)=>{
    const actor=(await access.verifiedStaff([c.sponsor],c.team))?.[0];
    check(id(actor?.person)===c.person,'sponsor');
    const snap=await (deps.snapshot||tw.snapshot)({get:client().get,sponsorGet:deps.twGet,c,signal,now:now(),financial,preview});
    check([...c.lists,...(c.delivery?.watchLists||[])].every(k=>snap.base.lists.some(l=>l.id===k)),'list_scope');
    const extra=await (deps.sources||sources)(c,deps,signal);
    let engineering;
    if(c.github){
      const saved=await store.read(github.feed(c));
      engineering=github.evidence(c,saved,[...snap.base.tasks,...snap.restricted.tasks],now());
      if(engineering.gap)extra.gaps.push(engineering.gap);
      if(!engineering.gap)extra.rows.push(...engineering.rows.map(({id,text,revision})=>({id,text,revision})));
    }
    const restricted={...snap.base,...snap.restricted,sources:extra.rows};
    return {snap,restricted,actor,engineering,gaps:extra.gaps,sharedHash:hash(snap.base),privateHash:hash(restricted),
      fingerprint:hash([snap.fingerprint,extra,snap.owner,snap.permissions])};
  };
  async function configure(input,version=0) {
    const c=configuration(input,financial);
    const {snap,gaps}=await read(c,AbortSignal.timeout(40000),true);
    if(c.channel){
      check(!gaps.includes('channel'),'channel_scope');
      await room(c,deps);
    }
    if(c.delivery){
      check(snap.base.people.some(p=>p.id===c.delivery.worker&&p.staff)&&tw.yes(snap.permissions['edit-all-tasks']),'delivery_scope');
      check(c.delivery.qaLists.every(k=>snap.restricted.lists.some(l=>l.id===k)),'private_scope');
    }
    if(c.mode==='acting'){
      if(c.allow.includes('create'))check(tw.yes(snap.permissions['add-tasks']),'create');
      if(c.allow.includes('annotate'))check(tw.yes(snap.permissions['edit-all-tasks']),'edit');
    }
    check(c.mode==='shadow'||[c.nora,c.person].includes(snap.owner),'ownership');
    const result=await store.update(key(c.project),old=>{
      if((old?.version||0)!==version||old?.sending)return null;
      if(old?.issue==='unconfirmed'&&!input.reconciledKey)return null;
      if(old?.issue==='unconfirmed'&&old.receipts.at(-1)?.key!==input.reconciledKey)return null;
      return {config:c,name:snap.base.project.name,owner:snap.owner,paused:false,sending:null,receipts:old?.receipts||[],feedback:old?.feedback||[],actions:[],
        metrics:old?.metrics||{},next:0};
    });
    check(result.changed,'conflict');
    return review(result.value);
  }
  async function run(k,signal) {
    const token=randomUUID(),start=now();
    const claim=await store.update(k,r=>{
      if(!r||r.paused||r.next>start||r.lease?.until>start)return null;
      if(r.sending){
        r.receipts.push({...r.sending,status:'uncertain'});
        r.sending=null;r.paused=true;r.issue='unconfirmed';r.lease=null;return r;
      }
      return {...r,lease:{token,until:start+300000}};
    });
    if(!claim.changed||claim.value.paused)return;
    const old=claim.value,c=old.config;
    const locked=async change=>{
      const result=await store.update(k,r=>r?.lease?.token===token&&r.lease.until>now()&&!r.paused?change(r):null);
      check(result.changed,'conflict');
      return result.value;
    };
    let candidate;
    try {
      const data=await read(c,signal,c.mode==='shadow'||!old.started);
      const {snap,restricted,sharedHash,privateHash,fingerprint,gaps}=data;
      if(c.mode!=='shadow'&&snap.owner!==c.nora){
        await locked(r=>({...redact(r,'awaiting_owner'),owner:snap.owner,next:now()+60000,checked:now()}));return;
      }
      const evaluate=async(name,body,h)=>{
        const prior=old[name];
        if(prior?.hash===h&&!old.refresh&&start-prior.at<DAY)return prior;
        const refs=require('./planning').references(body);
        const previous={...prior,records:(prior?.records||[]).filter(r=>{
          const ref=refs.get(r.source);
          return ref&&Object.values(ref).some(v=>typeof v==='string'&&v.includes(r.quote));
        }),
          receipts:old.receipts.filter(r=>r.scope===name),feedback:old.feedback.filter(f=>f.scope===name)};
        const result=await plan({data:body,prior:previous,config:c,now:start,financial,signal,infer,expression,restricted:name==='private'});
        return {...result,hash:h,today:body.today};
      };
      const [shared,personal,roadmap]=await Promise.all([evaluate('shared',snap.base,sharedHash),
        restricted.tasks.length||restricted.sources.length?evaluate('private',restricted,privateHash):null,
        c.delivery?delivery.delivery({c,snap,actor:data.actor,client:client(),deps,signal,now:start,receipts:old.receipts,
          prior:old.delivery?.analysis,sources:restricted.sources}):null]);
      signal.throwIfAborted();
      const actions=[];
      if(roadmap?.gap)gaps.push(roadmap.gap);
      if(roadmap)for(const a of roadmap.actions){
        const item=effects.bind(c,a,hash([fingerprint,roadmap.revision]),true);
        if(!old.receipts.some(v=>v.key===item.key))actions.push({...item,expires:start+windowMs});
      }
      for(const [p,h] of [[shared,sharedHash],[personal,privateHash]])for(let a of p?.proposals||[]){
        if(roadmap?.rows.some(v=>v.task===a.task&&['monitor','unknown_stage'].includes(v.state))&&
          ['nudge','move_date','reassign','create'].includes(a.kind))continue;
        if(roadmap&&a.kind==='reassign'&&a.person!==c.delivery.worker)continue;
        if(roadmap&&a.task&&roadmap.actions.some(v=>v.task===a.task)&&
          ['move_date','reassign','nudge','escalate'].includes(a.kind))continue;
        if(a.kind==='status'&&c.broadcast)a={...a,aggregate:true,task:'',text:effects.progress(snap.base)};
        const item=effects.bind(c,a,h,p===personal);
        if(actions.some(v=>v.subject===item.subject)||old.receipts.some(v=>v.key===item.key||item.kind==='escalate'&&v.items?.includes(item.key)))continue;
        const prior=old.actions.find(v=>v.key===item.key);
        actions.push({...item,expires:p.at+DAY,state:prior?.state||null});
      }
      if(roadmap?.outcome==='ready_for_signoff'&&c.allow.includes('escalate')&&
        !old.receipts.some(v=>v.milestone==='signoff'&&v.status==='verified')){
        const text=snap.base.project.name+' has no open work in the delivery plan or open project milestones. Can you confirm final signoff or flag anything still missing?';
        if(!financial(text)){
          const notice=effects.bind(c,{kind:'escalate',text,milestone:'signoff',source:'project',task:'',reason:'Delivery review'},fingerprint,true);
          if(!old.receipts.some(v=>v.key===notice.key))actions.push({...notice,expires:start+windowMs});
        }
      }
      // One sponsor DM covers both lanes and invites exact approval only in a signed DM.
      const escalations=actions.filter(a=>a.kind==='escalate'&&a.authority==='automatic');
      const pending=actions.filter(a=>a.authority==='approval'&&!a.state);
      if(c.mode==='acting'&&c.allow.includes('escalate')&&(pending.length||escalations.length>1)){
        const parts=escalations.map(a=>a.text);
        if(pending.length)parts.push('I can walk you through the proposed changes for '+snap.base.project.name+' whenever you’re ready.');
        const text=parts.join('\n\n');
        if(!financial(text)&&text.length<2600){
          const bundle=effects.bind(c,{kind:'escalate',text,source:'project',reason:'Sponsor review',
            task:'',milestone:escalations.find(v=>v.milestone)?.milestone,items:[...escalations,...pending].map(a=>a.key)},fingerprint,true);
          for(const e of escalations)actions.splice(actions.indexOf(e),1);
          if(!old.receipts.some(v=>v.key===bundle.key))actions.unshift({...bundle,expires:start+DAY});
        }
      }
      const row=await locked(r=>({...r,name:snap.base.project.name,shared,private:personal,delivery:roadmap,actions,owner:snap.owner,started:true,refresh:false,
        fingerprint,metrics:measures(old,shared,start),githubChecked:data.engineering?.observed,checked:start,issue:null,gaps}));
      const a=actions.sort((a,b)=>Number(!!b.state)-Number(!!a.state))
        .find(v=>v.expires>now()&&effects.allowedNow(row,v,now())&&!(old.deferred?.[v.key]>now()));
      if(!a){await locked(r=>({...r,lease:null,next:now()+windowMs}));return;}
      candidate=a.key;
      const receipt={key:a.key,kind:a.kind,scope:a.scope,subject:a.subject,at:now(),
        items:a.items,milestone:a.milestone,task:a.task,due:a.due,recipient:a.kind==='status'&&c.channel||a.person||c.sponsor};
      const before=async verifyAudience=>{
        const fresh=await read(c,signal);
        check(fingerprint===fresh.fingerprint&&a.expires>now(),'changed');
        if(delivery.kinds.includes(a.kind)){
          const current=await (deps.capacity||loadCapacity)({c,snap:fresh.snap,actor:fresh.actor,client:client(),deps,signal,now:now()});
          check(roadmap.revision===current.revision,'capacity_changed');
        }
        if(verifyAudience)await verifyAudience();
        signal.throwIfAborted();
        await locked(r=>!r.sending&&effects.allowedNow(r,a,now())?{...r,sending:receipt}:null);
      };
      const result=await (deps.execute||effects.execute)({a,c,snapshot:snap,client:client(),deps,signal,now:now(),before});
      await locked(r=>{
        check(r.sending||result.status==='acknowledged','unconfirmed');
        r.receipts=[...r.receipts,{...receipt,...result}].slice(-200);
        return {...r,actions:r.actions.filter(v=>v.key!==a.key),lease:null,sending:null,next:now()+60000};
      });
    }catch(e){
      const code=e.pm||'read_or_model_failed';
      await store.update(k,r=>{
        if(r?.lease?.token!==token)return null;
        const pause=['transferred','identity_mismatch','inactive','membership','private_scope','sponsor','list_scope'].includes(code);
        if(r.sending){
          r.receipts.push({...r.sending,status:'uncertain'});
          return {...r,issue:'unconfirmed',sending:null,lease:null,paused:true};
        }
        if(pause)return {...redact(r,code),paused:true,owner:null};
        if(candidate){
          const pending=new Set(r.actions.map(v=>v.key));
          r.deferred=Object.fromEntries(Object.entries(r.deferred||{}).filter(([k])=>pending.has(k)));
          r.deferred[candidate]=now()+windowMs;
        }
        return {...r,lease:null,issue:code,next:now()+300000};
      });
    }
  }
  async function tick({signal=AbortSignal.timeout(245000)}={}) {
    const enrolled=await store.scan('pmproject');
    // A new ownership assignment is visible for enrollment. It supplies no grants.
    if(enrolled.length&&!deps.client){
      const k=keyFor('pmdiscovery','owned');
      const claim=await store.update(k,r=>r?.next>now()?null:{...r,next:now()+3600000});
      if(claim.changed)try{
        const {get}=client(),c=enrolled[0].value.config;
        await tw.identify(get,c.nora,signal);
        const {rows}=await require('../brain/agency-directory').teamworkPages(get,'/projects/api/v3/projects.json?status=ACTIVE','projects',signal);
        const ids=rows.filter(p=>p.status==='active'&&id(p.projectOwner)===c.nora&&validId(p.id)).map(id);
        await store.update(k,r=>({...r,ids,at:now()}));
      }catch{await store.update(k,r=>({...r,ids:[],next:now()+300000}));}
    }
    for(const item of enrolled){
      signal.throwIfAborted();
      if(!item.value.paused&&item.value.next<=now())await run(item.key,signal);
    }
  }
  async function control({action,config,project,version}) {
    if(action==='configure')return configure(config,version);
    if(action==='preview'){
      const c=configuration(config,financial);
      check(c.delivery,'config');
      const signal=AbortSignal.timeout(100000);
      const {snap,restricted,actor,gaps}=await read(c,signal,true);
      const old=await store.read(key(c.project));
      const preview=await delivery.delivery({c,snap,actor,client:client(),deps,signal,now:now(),receipts:old?.receipts||[],sources:restricted.sources});
      if(preview.gap)gaps.push(preview.gap);
      return {gaps,owner:snap.owner===c.nora,ready:true,kinds:[...new Set(preview.actions.map(a=>a.kind))]};
    }
    check(validId(project)&&['pause','review','resume'].includes(action),'config');
    const result=await store.update(key(project),r=>{
      if(!r||r.version!==version||r.sending||action!=='pause'&&r.lease?.until>now())return null;
      if(r.issue==='unconfirmed')return null;
      if(action==='pause')return {...redact(r,'paused'),paused:true};
      if(action==='review'&&r.paused)return null;
      return {...r,paused:false,refresh:true,next:0};
    });
    check(result.changed,'conflict');return review(result.value);
  }
  async function current(r,team,user) {
    const c=r?.config;
    check(c&&c.team===team&&c.sponsor===user&&!r.paused&&r.shared&&now()-r.checked<2*windowMs,'unavailable');
    const data=await read(c,AbortSignal.timeout(20000),c.mode==='shadow');
    check(r.fingerprint===data.fingerprint,'changed');
    const row=await store.read(key(c.project));
    check(row?.version===r.version,'changed');
    return row;
  }
  async function insight(project,team,user){
    const r=await store.read(key(project));
    if(r?.config.sponsor!==user||r.config.team!==team||r.paused||!r.shared)return null;
    const c=r.config;
    const verify=async()=>{
      const s=await (deps.snapshot||tw.snapshot)({get:client().get,sponsorGet:deps.twGet,c:{...c,privateLists:[]},
        signal:AbortSignal.timeout(9000),now:now(),financial,preview:c.mode==='shadow'});
      const v=await store.read(key(project));
      return v?.version===r.version&&hash(s.base)===r.shared.hash;
    };
    if(!await verify())return null;
    return {data:{asOf:r.checked,health:r.shared.health,summary:r.shared.summary,priorities:r.shared.priorities,
      decisions:r.shared.records.slice(0,6),mode:c.mode},verify};
  }
  async function inbound(event,source){
    const m=/^PM (status|pause|approve|reject|helpful|unhelpful) ([a-f0-9]+)$/i.exec(event.text?.trim()||'');
    if(!m)return null;
    const actor=signedActor(event,source);
    if(!actor||event.subtype||event.thread_ts)return null;
    const [team,user]=actor.split('/'),act=m[1].toLowerCase(),k=m[2].toLowerCase();
    try {
      if(['pause','status'].includes(act)){
        const r=await store.read(key(k));
        check(r&&r.config.team===team&&r.config.sponsor===user,'unavailable');
        if(act==='pause'){
          check(id((await access.verifiedStaff([user],team))?.[0]?.person)===r.config.person,'sponsor');
          await control({action:'pause',project:k,version:r.version});return 'Paused PM work on '+k+'.';
        }
        const row=await current(r,team,user);
        const body=digest(row);
        check(!financial(body),'restricted');
        // Keep sponsor-only evidence out of the generic Slack response audit.
        const dm=await deps.slack('conversations.open',{users:user});
        check(dm.channel?.id===event.channel,'recipient');
        const sent=await deps.slack('chat.postMessage',{channel:event.channel,text:body,unfurl_links:false,unfurl_media:false,parse:'none'});
        check(sent.ok&&sent.channel===event.channel,'unconfirmed');
        return '';
      }
      return await decide(team,user,act,k);
    } catch{return 'I couldn’t verify a current PM review for that request. No change made.';}
  }
  async function decide(team,user,act,k,project){
      check(k.length===20,'approval');
      const feedback=['helpful','unhelpful'].includes(act);
      const rows=(await store.scan('pmproject')).filter(({value:r})=>r.config.team===team&&r.config.sponsor===user&&
        (feedback?r.receipts:r.actions).some(a=>a.key===k));
      check(rows.length===1&&(!project||rows[0].value.config.project===project),'approval');
      const row=await current(rows[0].value,team,user);
      const result=await store.update(rows[0].key,r=>{
        if(!r||r.version!==row.version||r.lease||r.paused)return null;
        if(feedback){
          const receipt=r.receipts.find(a=>a.key===k);
          if(r.feedback.some(f=>f.key===k))return null;
          r.feedback=[...r.feedback,{key:k,scope:receipt.scope,kind:receipt.kind,at:now(),value:act}].slice(-25);
          r.refresh=true;
        }else{
          const a=r.actions.find(a=>a.key===k);
          if(!a||a.authority!=='approval'||a.state||a.expires<=now())return null;
          if(act==='approve')a.state='approved';
          else{
            r.actions=r.actions.filter(v=>v.key!==k);
            r.receipts=[...r.receipts,{at:now(),key:k,kind:a.kind,subject:a.subject,scope:a.scope,status:'declined'}].slice(-200);
          }
        }
        r.next=0;return r;
      });
      check(result.changed,'conflict');
      return feedback?'Recorded your feedback.':act==='approve'?'Approved this exact proposal. I’ll recheck the project before acting.':'Declined. I’ll leave that change alone.';
  }
  const conversation=require('./dialogue').dialogue({deps,read,control,decide,key});
  async function view(){
    const rows=await store.scan('pmproject');
    const discovered=rows.length?await store.read(keyFor('pmdiscovery','owned')):null;
    return {projects:rows.map(({value})=>review(value)),unmanaged:(discovered?.ids||[]).filter(p=>!rows.some(r=>r.value.config.project===p))};
  }
  const progress=(token,raw)=>github.receive(deps,token,raw);
  return {tick,configure,progress,view,control,inbound,insight,prepare:conversation.prepare,converse:conversation.inbound};
}
function quality(rows,at){
  const values=rows.map(r=>r.value);
  const actions=values.flatMap(r=>r.receipts).filter(v=>v.at>=at-DAY);
  const feedback=values.flatMap(r=>r.feedback).filter(v=>v.at>=at-DAY);
  return {projects:values.length,paused:values.filter(r=>r.paused).length,
    overdueReviews:values.filter(r=>!r.paused&&at-(r.checked||0)>2*windowMs).length,
    verified:actions.filter(a=>a.status==='verified').length,uncertain:actions.filter(a=>a.status==='uncertain').length,
    declined:actions.filter(a=>a.status==='declined').length,helpful:feedback.filter(v=>v.value==='helpful').length,
    unhelpful:feedback.filter(v=>v.value==='unhelpful').length};
}
module.exports={projectManagement,configuration,digest,review,key,quality};
