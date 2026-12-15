'use strict';

const {keyFor} = require('../collaboration-store');
const {policy} = require('../access-context');

const variables = ['NORA_COLLAB_POLICY','NORA_SLACK_KNOWLEDGE_POLICY','NORA_MEETING_DM_KNOWLEDGE_POLICY'];
const supported = new Set(['wiki','teamwork','confluence','fleet','meeting']);
const stop = new Set(('the a an our their for and we with you what whats when who how update about from latest currently '+
  'going on have does any most would can tell have been had this that which according wiki client teamwork fleet confluence').split(' '));
const tokens = text => [...new Set(String(text || '').toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) || [])]
  .filter(w=>!stop.has(w)).map(w=>w.length>4 ? w.replace(/s$/,'') : w);
// In a short natural question, a rare conversational word in an unrelated
// page title can outrank the actual subject. Leave stored postings intact.
const filler=new Set('do did guys normally usually handle please me could should need your here there get it is are am to be just'.split(' '));
function questionTerms(text) {
  return (text.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu)||[])
    .filter(w=>!filler.has(w) && (!stop.has(w)||w==='client')).map(w=>w.length>4?w.replace(/s$/,''):w);
}
const bindingKey = resource => keyFor('contextindex',resource);
function configured() {
  const bindings = new Map();
  for (const variable of variables) {
    const cfg = policy(variable);
    for (const resource of Object.values(cfg?.resources || {})) {
      if (supported.has(resource.type)) bindings.set(bindingKey(resource),resource);
    }
  }
  return bindings;
}
function compile(rows) {
  const postings = new Map();
  for (const [i,row] of rows.entries()) {
    for (const [words,weight] of [[row.body,1],[row.heading,3]]) for (const word of words) {
      if (!postings.has(word)) postings.set(word,new Map());
      postings.get(word).set(i,weight);
    }
  }
  return {rows,postings};
}
function internalContext({store, directory, semantic, github, bindings=configured, now=Date.now, logger=console}) {
  const shards = new Map();
  async function refresh(key, resource, signal) {
    const stamp=now();
    const interval=resource.type==='meeting' ? 5*60000 : 60*60000;
    const claim=await store.update(key, prev=>prev?.next>stamp && (!semantic || prev.directoryVersion || prev.attempt) ? null :
      {...prev,next:stamp+60000,attempt:stamp,expires:stamp+86400000});
    let row=claim.value;
    if (claim.changed) {
      try {
        const docs=await directory(resource,signal);
        signal?.throwIfAborted();
        const records=docs.map(d=>({id:d.id, modified:d.updated, heading:tokens(d.title).slice(0,50),body:tokens(d.description).slice(0,240)}));
        row=(await store.update(key,prev=>prev?.attempt===stamp ? {records,directoryVersion:1,updated:stamp,next:now()+interval,expires:stamp+86400000} : null)).value;
      } catch {
        logger.warn('Internal context refresh unavailable for '+resource.type);
      }
    }
    if (row?.updated && row.updated !== shards.get(key)?.updated) shards.set(key,{...compile(row.records),updated:row.updated});
  }
  async function tick({signal}={}) {
    await Promise.all([index(signal),github?.refresh(signal||AbortSignal.timeout(48000)).catch(()=>logger.warn('GitHub refresh deferred'))]);
  }
  async function index(signal) {
    const grants=bindings();
    for (const key of shards.keys()) if (!grants.has(key)) shards.delete(key);
    const entries=[...grants];
    for (let i=0;i<entries.length;i+=3) {
      signal?.throwIfAborted();
      await Promise.all(entries.slice(i,i+3).map(([key,r])=>refresh(key,r,signal)));
    }
    if(semantic)await semantic.tick(grants,r=>shards.get(bindingKey(r)),signal);
  }
  function find(scope,question,resources=scope?.resources || [],prior='',decision={}) {
    if (!scope) return [];
    const requested=decision.sources || [];
    const text=question.toLowerCase();
    const terms=questionTerms(question).filter(w=>w!=='client');
    const words=terms.length ? new Set(terms) : tokens(question);
    const candidates=[];
    const scoped=resources.filter(id=>scope.resources.includes(id));
    const clientName=r=>(r.clientName || r.vault?.replaceAll('-',' ') || '').toLowerCase();
    const named=scoped.map(id=>clientName(scope.catalog[id])).filter(n=>n && text.includes(n));
    const follow=decision.route==='followup';
    for (const id of scoped) {
      const r=scope.catalog[id], name=clientName(r);
      if ((requested.length && !requested.includes(r.type)) || (name && named.length && !named.includes(name))) continue;
      const client=Boolean(name && (text.includes(name) || (follow && prior.toLowerCase().includes(name))));
      const operational=['teamwork','fleet'].includes(r.type);
      if (operational && (client || requested.includes(r.type))) {
        candidates.push({id,doc:'record',score:client ? 18 : 8,type:r.type});continue;
      }
      const shard=shards.get(bindingKey(r));
      if (!shard || now()-shard.updated>=86400000) continue;
      const scores=new Map();
      for (const w of words) {
        if (name && tokens(name).includes(w)) continue;
        const hits=shard.postings.get(w);
        if (!hits) continue;
        const specificity=1+Math.log((1+shard.rows.length)/(1+hits.size));
        for (const [i,weight] of hits) scores.set(i,(scores.get(i)||0)+weight*specificity);
      }
      for (const [i,score] of [...scores].sort((a,b)=>b[1]-a[1]).slice(0,2)) {
        // In a small authorized catalog even a unique body match may
        // never reach the normal corpus-wide threshold.
        if(score>=3 || shard.rows.length<15) candidates.push({id,doc:shard.rows[i].id,score:score+(client?3:0),type:r.type});
      }
      if (client && r.type==='wiki' && !scores.size && r.briefingPages?.length)
        candidates.push({id,doc:r.briefingPages[0],score:5,type:r.type});
    }
    candidates.sort((a,b)=>b.score-a.score);
    const first=new Map();
    for(const hit of candidates) if(!first.has(hit.type)) first.set(hit.type,hit);
    return [...first.values(),...candidates.filter(h=>first.get(h.type)!==h)].slice(0,6).map(h=>[h.id,h.doc]);
  }
  // A literal index miss need not force another literal search. Offer a
  // bounded choice from this grant's filtered directory, never the bodies.
  function wikiPages(scope,id) {
    const r=scope?.resources.includes(id) && scope.catalog[id];
    if(r?.type!=='wiki')return [];
    const shard=shards.get(bindingKey(r));
    if(!shard || now()-shard.updated>=86400000)return [];
    let remaining=2400;
    return shard.rows.slice(0,64).map(row=>row.id).filter(path=>(remaining-=path.length+3)>=0);
  }
  return {tick,find,wikiPages,semantic};
}
module.exports={internalContext,bindingKey,questionTerms};
