'use strict';

const {identity}=require('./semantic-passages');
const {semanticStore}=require('./semantic-store');
const {semanticSync}=require('./semantic-sync');
const local=require('./embedding');

// Rank only inside the current resource intersection. Return pointers, never
// vector-side text. A failed lookup still has the existing live tool path.
function semanticContext({db,store,knowledge,financial,github,embed=local.embed,
  vectors=semanticStore({db,model:local.model,dimensions:local.dimensions}),logger=console}) {
  async function matches(keys,question,signal,limit=6) {
    if(!keys.length || !question?.trim() || financial(question))return [];
    const budget=AbortSignal.timeout(650);
    const bounded=signal ? AbortSignal.any([signal,budget]) : budget;
    const work=async()=>{
      const [vector]=await embed([question.slice(0,1000)],bounded);
      bounded.throwIfAborted();
      return vectors.search(keys,vector,limit);
    };
    try{
      bounded.throwIfAborted();
      const hits=await Promise.race([work(),new Promise(resolve=>bounded.addEventListener('abort',()=>resolve([]),{once:true}))]);
      signal?.throwIfAborted();
      return hits.filter(h=>keys.includes(h.key)&&h.score>=0.24);
    }catch{
      signal?.throwIfAborted();
      return [];
    }
  }
  async function rank(scope,resources,question,decision,prior,signal){
    const allowed=new Map();
    const scoped=resources.filter(id=>scope.resources.includes(id));
    const names=r=>[r.clientName,r.vault?.replaceAll('-',' '),...(r.voiceAliases||[])].filter(Boolean);
    const named=(r,q)=>names(r).some(n=>q.toLowerCase().includes(n.toLowerCase()));
    const follow=decision.route==='followup'||decision.focus==='last';
    const explicit=scoped.some(id=>named(scope.catalog[id],question));
    const subject=explicit?question:follow&&prior||'';
    const specific=subject && scoped.some(id=>named(scope.catalog[id],subject));
    for(const id of scoped){
      const r=scope.catalog[id];
      // Private meeting content goes through the separate attendee check.
      if(r.type==='meeting'||(decision.sources?.length&&!decision.sources.includes(r.type)))continue;
      if(specific && names(r).length && !named(r,subject))continue;
      if(financial(r.title))continue;
      const key=identity(r);
      if(key)allowed.set(key,id);
    }
    const query=follow && prior && !explicit?question+' '+prior:question;
    const result=await matches([...allowed.keys()],query,signal,10);
    const hits=result.map(h=>({...h,resource:allowed.get(h.key)}));
    // Keep enough alternatives for paraphrases, without opening ten pages
    // from the same large site on every request.
    const selected=[];
    for(const h of hits)if(!selected.some(s=>s.key===h.key))selected.push(h);
    for(const h of hits)if(!selected.includes(h))selected.push(h);
    return selected.slice(0,4);
  }
  async function meetings(ids,question,signal,limit=3){
    const keys=ids.map(botId=>identity({type:'meeting',botId}));
    return (await matches(keys,question,signal,limit)).filter(h=>h.key===identity({type:'meeting',botId:h.id}));
  }
  async function brief(sections,question,signal){
    // Brief grants cover only the visible sample. Even the order of its
    // citations must not depend on hidden tasks or private wiki pages.
    if(sections.length<2 || financial(question))return sections;
    const candidates=sections.slice(0,12).filter(s=>s.text && !financial(s.text));
    if(!candidates.length)return sections;
    const budget=AbortSignal.timeout(650);
    try {
      const [q,...docs]=await Promise.race([embed([question,...candidates.map(s=>s.text)],
        signal?AbortSignal.any([signal,budget]):budget),new Promise(resolve=>budget.addEventListener('abort',()=>resolve([]),{once:true}))]);
      signal?.throwIfAborted();
      if(!q)return sections;
      const scores=new Map(candidates.map((s,i)=>[s,docs[i].reduce((v,x,j)=>v+q[j]*x,0)]));
      return [...sections].sort((a,b)=>(scores.get(b)||0)-(scores.get(a)||0));
    }catch{signal?.throwIfAborted();return sections;}
  }
  const observe=stats=>logger.info?.('Semantic retrieval '+JSON.stringify(stats));
  return {rank,meetings,brief,observe,warm:local.warm,activity:matches,tick:semanticSync({github,db,store,knowledge,vectors,embed,financial,logger})};
}
module.exports={semanticContext};
