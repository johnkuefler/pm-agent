'use strict';

const {randomUUID}=require('node:crypto');
const {keyFor}=require('../collaboration-store');
const {reportKey}=require('../interaction-quality');
const models=require('../models');
const {lab,probes,validPhrase}=require('./learning-lab');
const care=require('./social/care');
const key=keyFor('learning','delivery');
const day=86400000;
const central=new Intl.DateTimeFormat('en-US',{timeZone:'America/Chicago',weekday:'short',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',hourCycle:'h23'});
const initial=()=>({version:0,active:care.original,history:[],cases:[],confirmed:[],candidate:null});
const measures=[['incomplete','reviewed'],['socialConcerns','reviewed'],['noProgress','followupsRated'],
  ['zoomMissed','zoomCompletionRated'],['zoomNoProgress','zoomFollowupsRated'],['permissionConcerns','reviewed']];
function snapshot(report,at) {
  if(!report?.evaluation || report.at<at-900000 || report.at>at)return null;
  const d=report.evaluation.daily;
  return {at:report.at,capped:!!(report.evaluation.capped||report.zoom?.review?.capped),
    counts:measures.map(([k,n])=>[d[k]||0,d[n]||0])};
}
function monitor(before,after) {
  if(!before||!after||after.at-before.at<day||before.capped||after.capped)return [];
  return before.counts.flatMap(([old,n],i)=>{
    const [current,m]=after.counts[i];
    return Math.min(n,m)>=5 && current/m>old/n ? [i]:[];
  });
}
function currentPass(c,at) {
  const t=c?.trial;
  return t?.passed===true && Number.isSafeInteger(t.at) && t.at<=at && at-t.at<=7*day &&
    t.responder===models.model('conversation') && ['fast','reasoning'].includes(t.judgeRole) &&
    t.judge!==t.responder && t.judge===models.model(t.judgeRole);
}
function learning({store,quality,financial,now=Date.now,engine=lab({financial}),publish=care.refresh}) {
  const read=async()=>await store.read(key)||initial();
  function sync(s){if(validPhrase(s.active))publish(s.active,s.version);}
  async function refresh(){sync(await read());}
  async function view(){
    const {seen,...s}=await read(),at=now(),report=await store.read(reportKey);
    const today=snapshot(report,at);
    if(s.candidate?.trial?.passed && !currentPass(s.candidate,at))s.candidate={...s.candidate,trial:null};
    const trend=window=>window?.hours ? {hours:window.hours,counts:measures.map(([k,n])=>[window[k]||0,window[n]||0])} : null;
    return {...s,today,current:trend(report?.evaluation?.current),previous:trend(report?.evaluation?.previous),watch:s.changedAt && today?.at>=s.changedAt+day?monitor(s.before,today):[],
      busy:s.lease?.until>at};
  }
  async function decide({action,id,version,phrase}){
    if(!Number.isSafeInteger(version))return null;
    const at=now(),before=snapshot(await store.read(reportKey),at);
    const result=await store.update(key,previous=>{
      const s=previous||initial(),c=s.candidate;
      if(version!==s.version || (action!=='rollback' && (s.request || s.lease?.until>at)))return null;
      if(action==='confirm'){
        const item=s.cases.find(t=>t.id===id);
        if(!item||item.kind!=='behavior'||s.confirmed.some(t=>t.id===id))return null;
        s.confirmed.push(item);
        s.cursor=s.confirmed.length-1;
        // A candidate must be tested against newly confirmed failures.
        if(c && !c.caseIds.includes(id) && c.trial?.passed)delete c.trial;
      } else if(action==='reject' && c && c.id===id){
        s.rejectedAt=at;s.candidate=null;
      } else if(action==='approve'||action==='rollback'){
        const next=action==='approve'?c:s.history.find(t=>t.id===id&&t.replaced);
        if(!next||next.id!==id||phrase!==next.phrase||!validPhrase(phrase)||phrase===s.active)return null;
        if(action==='approve'&&(c.base!==s.active||!currentPass(c,at)))return null;
        s.history.unshift({id:randomUUID(),at,action,phrase:s.active,replaced:true,by:phrase});
        s.active=phrase;s.changedAt=at;s.before=before;s.candidate=null;s.request=null;
      } else if(action==='study'||action==='compare'){
        if(action==='compare'&&(!c||c.id!==id||c.trial?.passed===false||currentPass(c,at)))return null;
        if(action==='study' && s.studiedAt && at-s.studiedAt<3600000)return null;
        s.request=action;
      } else return null;
      delete s.lease;
      return s;
    });
    if(!result.changed)return null;
    sync(result.value);
    return view();
  }

  async function tick({signal=AbortSignal.timeout(360000)}={}){
    const at=now(),s=await read();
    sync(s);
    if(s.lease?.until>at||signal.aborted)return;
    const parts=Object.fromEntries(central.formatToParts(at).map(p=>[p.type,p.value]));
    const date=[parts.year,parts.month,parts.day].join('-');
    const nightly=Number(parts.hour)>=2 && s.date!==date;
    const weekly=parts.weekday==='Sun' && Number(parts.hour)>=4 && s.week!==date;
    const task=s.request || (nightly?'study':weekly?'compare':null);
    if(!task)return;
    const id=randomUUID();
    const claim=await store.update(key,prev=>{
      if((prev?.version||0)!==s.version)return null;
      // Retire passing evidence at claim time even if this worker dies before saving a result.
      const candidate=task==='compare' && s.candidate?.trial?.passed ? {...s.candidate,trial:null}:s.candidate;
      return {...s,candidate,request:null,lease:{id,task,until:at+420000},
        ...(task==='study'?{date,studiedAt:at}:{week:date})};
    });
    if(!claim.changed)return;
    let patch={};
    try {
      if(task==='study'){
        const samples=await quality.examples(at),cases=s.cases.filter(c=>c.at>at-7*day);
        const fresh=[];
        patch.seen=Object.fromEntries(Object.entries(s.seen||{}).filter(([,time])=>time>at-day));
        for(const {ref,...sample} of samples){
          if(ref && patch.seen[ref])continue;
          if(ref)patch.seen[ref]=at;
          signal.throwIfAborted();
          const item=await engine.abstract(sample,signal);
          if(item)fresh.push({...item,id:randomUUID(),at});
        }
        patch.cases=[...fresh,...cases].slice(0,42);
        patch.last={task,at,considered:samples.length,retained:fresh.length};
        // Reuse independently anonymized examples. Keep machine-selected
        // regressions separate from reviewed cases and the production policy.
        const behaviors=patch.cases.filter(c=>c.kind==='behavior');
        if(engine.recurring && behaviors.length>1 && (fresh.length || !s.regressions)){
          const picked=await engine.recurring(behaviors,signal);
          patch.regressions=[...new Map([...picked,...s.regressions||[]].map(c=>[c.id,c])).values()].slice(0,24);
          if(picked.some(t=>!s.candidate?.caseIds.includes(t.id)) && s.candidate?.trial?.passed)
            patch.candidate={...s.candidate,trial:null};
        }
        // A losing draft must not block new lessons or get repeated chances
        // to pass the judge by luck. Allow one revision without new evidence.
        const held=s.candidate?.trial?.passed===false ? s.candidate : null;
        const retry=held && !held.revised && held.trial.at<at-3600000;
        const missed=(s.regressions||[]).filter(c=>s.replay?.at>s.studiedAt && s.replay.failed.includes(c.id));
        const discovered=missed.length || fresh.some(c=>c.kind==='behavior');
        if((!s.candidate || held) && (retry || discovered)){
          const relevant=discovered?[...new Map([...missed,...behaviors].map(t=>[t.id,t])).values()].slice(0,6):held.examples;
          const prior=held && {phrase:held.phrase,slower:held.trial.slower,
            issues:held.trial.rows.filter(r=>r.result==='loss'||r.unsafe||!r.met)
              .slice(0,4).map(r=>r.reason)};
          const proposal=await engine.propose(s.active,relevant,signal,prior);
          if(proposal && validPhrase(proposal.phrase) && proposal.phrase!==s.active && proposal.phrase!==held?.phrase){
            patch.candidate={...proposal,id:randomUUID(),base:s.active,at,caseIds:relevant.map(c=>c.id),
              examples:relevant,revised:!!held&&!discovered,prior};
          }else if(held)patch.candidate={...held,revised:true};
        }
      } else {
        const c=s.candidate;
        patch.comparedAt=at;
        if (s.last?.task==='compare')patch.last=null;
        const pool=[...new Map([...s.confirmed,...s.regressions||[]].map(t=>[t.id,t])).values()];
        const offset=(s.cursor||0)%Math.max(pool.length,1);
        const rotate=pool.slice(offset).concat(pool.slice(0,offset)).slice(0,6);
        if(c && (!c.trial || c.trial.passed)){
          // Keep the replay budget independent of the size of the regression archive.
          const selected=[...new Map([...rotate,...c.examples].map(x=>[x.id,x])).values()];
          const trial=await engine.compare(s.active,c.phrase,[...probes,...selected],signal);
          patch.candidate={...c,trial:{...trial,at},caseIds:selected.map(x=>x.id)};
        }else if(rotate.length && engine.replay){
          patch.replay=await engine.replay(s.active,rotate,signal);
        }
        patch.cursor=pool.length?(offset+rotate.length)%pool.length:0;
      }
      signal.throwIfAborted();
    }catch{
      // The lease already retired any passing result. Preserve held trials on cancellation.
      patch={last:{at,task,failed:true}};
    }
    await store.update(key,current=>current?.lease?.id===id && current.lease.until>now()
      ? {...current,...patch,lease:null}:null);
  }
  return {refresh,tick,view,decide};
}
module.exports={learning,monitor,key};
