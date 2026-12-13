'use strict';

// Exercise the exact production indexer and encoder without external credentials.
function memoryVectors() {
  const rows=new Map();
  const id=r=>JSON.stringify([r.key,r.id]);
  return {
    list:async()=>[...rows.values()],
    replace:async row=>rows.set(id(row),row),
    remove:async records=>records.forEach(r=>rows.delete(id(r))),
    touch:async(records,t)=>records.forEach(r=>{rows.get(id(r)).checkedAt=t;}),
    async search(keys,q,limit) {
      return [...rows.values()].filter(r=>keys.includes(r.key)&&r.chunks.length).map(r=>{
        const candidates=r.chunks.map(({start,end,vector})=>({key:r.key,id:r.id,version:r.version,start,end,
          score:vector.reduce((n,v,i)=>n+q[i]*v,0)}));
        return candidates.sort((a,b)=>b.score-a.score)[0];
      }).sort((a,b)=>b.score-a.score).slice(0,limit);
    }
  };
}

function memoryState() {
  const data=new Map();
  return {read:async k=>data.get(k),scan:async()=>[],update:async(k,f)=>{
    const v=f(data.get(k));if(v)data.set(k,v);
    return {changed:Boolean(v),value:data.get(k)};
  }};
}

async function pilotContext(resource,lookup,report) {
  const {semanticContext}=require('../../src/runtime/brain/semantic-context');
  const {semanticSync}=require('../../src/runtime/brain/semantic-sync');
  const {embed}=require('../../src/runtime/brain/embedding');
  const opts={vectors:memoryVectors(),store:memoryState(),knowledge:lookup,financial:()=>false,embed};
  const sync=semanticSync({...opts,agency:()=>false});
  const stats=await sync(new Map([['docs',resource]]),()=>({updated:Date.now(),rows:[{id:'7258'}]}));
  if(stats.indexed!==1)throw Error('Pilot source not indexed');
  report.reads=0;
  const semantic=semanticContext(opts);
  return {find:()=>[],semantic:{async rank(...args) {
    const start=Date.now();
    const hits=await semantic.rank(...args);
    report.semantic_ms=Date.now()-start;
    report.semantic_hits=hits.length;
    return hits;
  }}};
}

module.exports={memoryVectors,memoryState,pilotContext};
