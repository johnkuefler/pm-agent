'use strict';

const {identity,hash,fingerprint,passages}=require('./semantic-passages');
const {registryKey}=require('./agency-brief');
const {meetingEvidence}=require('./agency-history');
const {keyFor}=require('../collaboration-store');
const HOUR=3600000;
const statusKey=keyFor('semanticjob','hourly');
const token=({key,id})=>key+'\n'+id;

function clientSources(client){
  return [
    ...client.vaults.map(vault=>({type:'wiki',transport:'mcp',vault,clientName:client.name,title:client.name+' wiki',
      link:'https://dashboard.tools.limelightmarketing.com/strategy/wiki/v/'+vault+'?path={path}'})),
    ...client.projects.map(p=>({type:'teamwork',projectId:p.id,title:p.name,clientName:client.name,
      link:new URL('/app/projects/'+p.id,process.env.TEAMWORK_BASE_URL).href})),
    ...client.agents.map(a=>({type:'fleet',agentSlug:a.slug,clientName:client.name,title:client.name+' / '+a.slug,
      link:'https://fleet.limelightmarketing.com/agents/'+a.slug+'?tab=runs'}))
  ];
}

// Use the same directory the brief service validated. This is an inventory,
// never an audience grant. A brief alone cannot authorize a raw read.
async function inventory({bindings,shard,store,db,stamp,agency,github}) {
  const sources=new Map(),missing=new Set(),rows=new Map();
  let unknownAgency=false;
  const add=r=>sources.set(identity(r),r);
  let vaults=new Map();
  if(agency) {
    const reg=await store.read(registryKey);
    if(reg?.format===2 && reg.updated>stamp-2*HOUR){
      vaults=new Map((await store.scan('agencywiki')).map(({value:v})=>[v.vault,v]));
      for(const client of reg.clients)clientSources(client).forEach(add);
    }else unknownAgency=true;
  }
  for(const r of bindings.values())if(r.type!=='meeting')add(r);
  function entry(key,r,id,modified) {
    const row={key,type:r.type,id,r,revision:modified?hash(modified):''};
    rows.set(token(row),row);
  }
  for(const [key,r] of sources) {
    if(r.type==='wiki' || (r.type==='confluence'&&!r.pageId)) {
      const index=shard(r),vault=r.type==='wiki' && r.transport==='mcp' && vaults.get(r.vault);
      if(index?.updated>stamp-2*HOUR) {
        for(const d of index.rows)entry(key,r,d.id,d.modified);
      }else if(vault?.updated>stamp-2*HOUR){
        for(const d of vault.pages)entry(key,r,d.path,d.updated);
      }else missing.add(key);
    }else entry(key,r,'record');
  }
  if(github)for(const r of await github.inventory())entry(identity(r),r,'record',r.revision);
  if(agency){
    const meetings=await db.q("SELECT t.bot_id,GREATEST(t.updated_at,a.updated_at) AS updated_at, "+
      "(a.value->'screen_notes'->0) IS NOT NULL AS visual FROM "+db.DB_SCHEMA+".transcripts t LEFT JOIN "+
      db.DB_SCHEMA+".app_state a ON a.key='meeting-assistance:'||t.bot_id WHERE t.ended IS NOT NULL AND t.utterance_count>0 "+
      "AND COALESCE(a.value->>'deleted','false')='false' ORDER BY t.ended DESC");
    for(const m of meetings.rows) {
      const r={type:'meeting',botId:m.bot_id};
      const item={key:identity(r),id:m.bot_id,type:r.type,r,visual:!!m.visual,changed:new Date(m.updated_at).getTime()};
      rows.set(token(item),item);
    }
  }
  return {rows,missing,unknownAgency};
}

function semanticSync({store,db,knowledge,vectors,embed,financial,github,now=Date.now,logger=console,
  agency=()=>process.env.NORA_AGENCY_BRIEFS==='1'}) {
  async function update(doc,previous,stamp,signal) {
    const {key,id,r,type}=doc;
    let version,page;
    if(type==='meeting'){
      const t=await db.getTranscript(id);
      const row=await db.getState('meeting-assistance:'+id);
      if(!t?.ended || t.bot_id!==id || !t.transcript?.length || row?.deleted || (row && row.bot_id!==id)){
        await vectors.remove([doc]);
        return;
      }
      const evidence=meetingEvidence(t.transcript,row,financial);
      version=evidence.revision;
      page={title:'',content:evidence.content};
    }else{
      try {
        page=type==='github'?await github.indexPage(r):await knowledge.indexPage(r,id,signal);
        version=doc.revision+':'+fingerprint(page);
      }catch(error){
        if(error.code!=='NORA_INDEX_SKIP')throw error;
        version=doc.revision+':'+(error.reason||'empty');
      }
    }
    signal?.throwIfAborted();
    if(previous?.version===version)return 'same';
    const parts=page?passages(page.content,page.title,financial):[];
    const values=parts.length?await embed(parts.map(p=>p.input),signal):[];
    signal?.throwIfAborted();
    await vectors.replace({key,type,id,version,checkedAt:stamp,
      chunks:parts.map(({start,end},i)=>({start,end,vector:values[i]}))});
    return parts.length?'indexed':'skipped';
  }
  async function run(bindings,shard,stamp,signal,retry) {
    const {rows,missing,unknownAgency}=await inventory({bindings,shard,stamp,store,db,agency:agency(),github});
    const prior=new Map((await vectors.list()).map(row=>[token(row),row]));
    const removed=[...prior].filter(([id,row])=>!rows.has(id)&&(!(unknownAgency||missing.has(row.key))||row.checkedAt<stamp-24*HOUR)).map(([,v])=>v);
    await vectors.remove(removed);
    const due=new Map(),touch=[];
    let deferred=0;
    for(const [id,d] of rows) {
      const old=prior.get(id);
      const changed=d.type==='meeting' ? d.changed>old?.checkedAt || (d.visual ?
        !old?.version?.startsWith('visual:ct:') : old?.version?.startsWith('visual:')) :
        d.revision && !old?.version?.startsWith(d.revision+':');
      if(old?.version && !changed && !old.version.endsWith(':skipped')) {
        if(old.checkedAt>stamp-HOUR)continue;
        // Permission restoration need not change the content revision.
        if(d.type==='meeting' || (d.revision && !old.version.endsWith(':denied'))) {touch.push(old);continue;}
      }
      const key=hash(id);
      if(retry[key]?.next>stamp) {deferred++;continue;}
      if(!due.has(d.type))due.set(d.type,[]);
      due.get(d.type).push(d);
    }
    const groups=[...due.values()];
    if(Object.keys(retry).length)for(const g of groups)
      g.sort((a,b)=>(retry[hash(token(a))]?.next||0)-(retry[hash(token(b))]?.next||0));
    const queue=[];
    // A cold Confluence import must not delay all the other sources.
    for(let i=0;groups.some(g=>i<g.length);i++)for(const g of groups)if(g[i])queue.push(g[i]);
    const stats={total:rows.size,removed:removed.length,missing:missing.size,indexed:0,skipped:0,errors:{},pending:queue.length,deferred};
    await vectors.touch(touch,stamp);
    const same=[];
    let cursor=0;
    // Leave capacity for interactive questions in a cold site import.
    // Identical directory revisions cost no page reads after backfill.
    let nextSiteRead=0;
    async function worker(){
      while(cursor<queue.length && now()-stamp<42000 && !signal?.aborted) {
        const doc=queue[cursor++],old=prior.get(token(doc));
        try {
          if(doc.type==='confluence'){
            const start=Math.max(nextSiteRead,now());
            nextSiteRead=start+700;
            if(start>now())await require('node:timers/promises').setTimeout(start-now(),undefined,{signal});
          }
          const result=await update(doc,old,stamp,signal);
          if(result==='same')same.push(old);
          else if(result)stats[result]++;
          delete retry[hash(token(doc))];
          stats.pending--;
        }catch(e) {
          if(signal?.aborted)break;
          const key=hash(token(doc)),delay=Math.min(HOUR,(retry[key]?.delay||60000)*2);
          retry[key]={next:stamp+delay,delay};
          if(e.code==='NORA_SOURCE_IDENTITY_MISMATCH')await vectors.remove([doc]);
          stats.errors[doc.type]=(stats.errors[doc.type]||0)+1;
        }
      }
    }
    await Promise.all(Array.from({length:4},worker));
    await vectors.touch(same,stamp);
    return stats;
  }
  return async function tick(bindings,shard,signal){
    const stamp=now();
    try{
      const claim=await store.update(statusKey,s=>s?.until>stamp?null:{...s,started:stamp,until:stamp+65000});
      if(!claim.changed)return;
      const retry=Object.fromEntries(Object.entries(claim.value.retry||{}).filter(([,v])=>v.next>stamp-2*HOUR));
      const stats=await run(bindings,shard,stamp,signal,retry);
      await store.update(statusKey,s=>s?.started===stamp?{...stats,retry,updated:now(),until:0}:null);
      if(stats.indexed || stats.removed || stats.pending)logger.info('Semantic context refresh',stats);
      return stats;
    }catch{logger.warn('Semantic refresh deferred. Existing knowledge reads remain available.');}
  };
}
module.exports={semanticSync,statusKey,inventory,clientSources};
