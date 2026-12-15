'use strict';
const {keyFor}=require('../collaboration-store');
const {hash}=require('./semantic-passages');
const {signed,githubClient}=require('../../integrations/github-activity');
const pm=require('../pm/github');
const HOUR=3600000;
const repoKey=(owner,id)=>keyFor('githubrepo',[owner,id]);
const directoryKey=owner=>keyFor('githubdirectory',owner);
const signalKey=owner=>keyFor('githubrefresh',owner);
const resource=r=>({type:'github',repoId:r.id,ownerId:r.owner,title:r.fullName,link:'https://github.com/'+r.fullName});
function page(r){
  const title=r.fullName;
  const lines=r.rows.map(row=>row.text);
  return {source:'github',title,content:[title+(r.archived?' (archived)':''),...lines].join('\n')};
}
// Use the existing private PM grant for externally owned projects. A signed
// snapshot is neither an organization membership nor a new audience grant.
async function sponsored(store,now,financial){
  const result=[];
  for(const {value:p} of await store.scan('pmproject')){
    const c=p.config;
    if(!c?.github||p.paused||!p.shared||!(p.checked>now-1800000)||p.owner!==c.nora)continue;
    const saved=await store.read(pm.feed(c));
    const report=pm.evidence(c,saved,[],now);
    if(report.gap)continue;
    const rows=report.rows.filter(r=>!financial(r.text)).map(r=>({text:r.text,url:r.link,at:Date.parse(r.at)}));
    result.push({id:c.github.id,owner:c.github.owner,fullName:c.github.repo,checked:saved.observed,rows,
      revision:hash(c.github,rows),sponsor:c.sponsor,team:c.team,person:c.person});
  }
  return result;
}
function activitySync({store,financial,app,policy,now=Date.now,client=app&&githubClient(app,financial),logger=console}){
  const owner=policy.owner,dir=directoryKey(owner),queue=signalKey(owner);
  async function catalog(){
    const current=await store.read(dir),stamp=now();
    const rows=current?.checked>stamp-2*HOUR?current.repos.filter(r=>r.checked>stamp-2*HOUR && r.owner===owner && (!app||!r.bootstrap)):[];
    const privateRows=await sponsored(store,stamp,financial);
    return [...rows,...privateRows].filter(r=>!financial(r.fullName));
  }
  async function read(r){
    const value=r.sponsor?(await sponsored(store,now(),financial)).find(s=>s.id===r.id&&s.sponsor===r.sponsor):
      await store.read(repoKey(owner,r.id));
    if(!r.sponsor&&!(await store.read(dir))?.repos?.some(m=>m.id===r.id&&m.revision===r.revision))return null;
    if(!value||value.team!==r.team||value.person!==r.person||value.id!==r.id||value.owner!==r.owner||value.fullName!==r.fullName||value.revision!==r.revision||
      value.checked<=now()-2*HOUR||financial(value.fullName))return null;
    return value;
  }
  async function inventory(){
    return (await catalog()).map(r=>({...resource(r),revision:r.revision,record:r}));
  }
  async function webhook(raw,signature){
    if(!signed(app,raw,signature))return false;
    const event=JSON.parse(raw);
    if(event.installation?.account?.id===owner||event.organization?.id===owner||event.repository?.owner?.id===owner){
      const id=event.repository?.id;
      // The payload can only request a fresh authorized read. Never persist payload text.
      await store.update(queue,q=>({...q,dirty:{...q?.dirty,[Number.isSafeInteger(id)?id:'directory']:now()}}));
    }
    return true;
  }
  async function refresh(signal){
    if(!client||app.owner!==owner)return;
    const stamp=now(),q=await store.read(queue);
    const dirty=q?.dirty||{};
    if(q?.next>stamp&&!Object.keys(dirty).length||q?.until>stamp)return;
    const claim=await store.update(queue,v=>v?.until>stamp?null:{...v,until:stamp+90000});
    if(!claim.changed)return;
    let refreshed=0,errors=0,total=0;
    const completed=new Set();
    try{
      const old=await store.read(dir);
      const repos=await client.list(signal);
      completed.add('directory');
      const enabled=new Map(repos.map(r=>[r.id,r]));
      total=repos.length;
      const byId=new Map((old?.repos||[]).filter(r=>enabled.get(r.id)?.fullName===r.fullName).map(r=>[r.id,r]));
      const due=repos.filter(r=>dirty[r.id]||byId.get(r.id)?.bootstrap||!(byId.get(r.id)?.checked>stamp-HOUR))
        .sort((a,b)=>Number(!!dirty[b.id])-Number(!!dirty[a.id])||(byId.get(a.id)?.checked||0)-(byId.get(b.id)?.checked||0));
      async function load(group){
        try{
          const results=await client.batch(group,signal);
          for(const result of results){
            const {rows,node,...meta}=result;
            await store.update(repoKey(owner,meta.id),v=>v?.checked>stamp?null:{...meta,rows,checked:stamp,expires:stamp+3*HOUR});
            byId.set(meta.id,{...meta,checked:stamp});
            completed.add(String(meta.id));refreshed++;
          }
        }catch{
          if(group.length>1&&!signal.aborted){
            for(const r of group){if(signal.aborted||now()-stamp>35000)break;await load([r]);}
          }else errors++;
        }
      }
      for(let i=0;i<due.length&&!signal.aborted&&now()-stamp<35000;i+=10)await load(due.slice(i,i+10));
      for(const id of Object.keys(dirty))if(!enabled.has(Number(id)))completed.add(id);
      const reposNow=[...byId.values()].filter(r=>r.checked>stamp-2*HOUR);
      const pending=due.length-refreshed;
      await store.update(dir,v=>v?.checked>stamp?null:{checked:stamp,total,repos:reposNow,pending,errors,expires:stamp+3*HOUR});
      const next=pending?stamp+60000:Math.min(stamp+HOUR,...reposNow.map(r=>r.checked+HOUR));
      await store.update(queue,v=>({...v,until:0,next,dirty:Object.fromEntries(Object.entries(v.dirty||{})
        .filter(([k,n])=>!completed.has(k)||n>stamp))}));
      logger.info('GitHub activity refresh',{total,refreshed,pending,errors});
    }catch{
      await store.update(queue,v=>({...v,until:0,next:now()+120000}));
      logger.warn('GitHub activity refresh unavailable');
    }
  }
  return {catalog,read,inventory,webhook,refresh,client,async indexPage(r){
    const row=await read(r.record);
    if(!row)throw Error('Stale GitHub snapshot');
    return page(row);
  }};
}
module.exports={activitySync,resource,page,repoKey,directoryKey,signalKey};
