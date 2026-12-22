'use strict';

const {keyFor,collaborationStore}=require('./collaboration-store');
const key=keyFor('brain','model-assignments');
const luna='gpt-6-luna', terra='gpt-6.1-terra', sol='gpt-6.2-sol';
const sonnet='claude-sonnet-5-6', opus='claude-opus-5-6', haiku='claude-haiku-5-5';
// Only offer swaps within a compatible provider and request shape. Never accept a URL or an arbitrary ID.
const choices={
  reasoning:[opus,sonnet,'claude-opus-4-8'],
  conversation:[sonnet,opus,'claude-sonnet-4-6'],
  fast:[haiku,sonnet,'claude-haiku-4-5-20251001'],
  slack:[luna,terra], voice:[luna,terra], background:[luna,terra],
  screen:[terra,luna], planning:[sol,terra],
  guide:['gpt-6.3-astra',sol], guideScreen:[luna,terra]
};
const defaults=Object.fromEntries(Object.entries(choices).map(([k,v])=>[k,v[0]]));
function valid(value) {
  return value && typeof value==='object' && !Array.isArray(value) &&
    Object.keys(value).length===Object.keys(choices).length &&
    Object.entries(choices).every(([role,ids])=>ids.includes(value[role]));
}
// Preserve unrelated operator choices and undo history in the same versioned write.
function upgrade(row){
  let changed=false;
  for(const set of [row?.assignments,row?.previous]){
    if(!set)continue;
    for(const role of Object.keys(choices)){
      const id=set[role];
      if(id!=='claude-sonnet-5-5' && id!=='claude-opus-5-5')continue;
      set[role]=id==='claude-sonnet-5-5'?sonnet:opus;
      changed=true;
    }
  }
  return changed && valid(row.assignments)?row:null;
}
function registry(){
  let state={version:0,assignments:defaults},timer;
  function accept(row){
    if(row && row.version>state.version && valid(row.assignments))state=row;
    return {choices,defaults,...state};
  }
  function model(role) {
    if(!Object.hasOwn(choices,role))throw Error('Unknown model role');
    return state.assignments[role];
  }
  // Small JSON replies must leave room for the answer. Thinking controls differ by generation.
  function claude(role,config) {
    const id=model(role);
    return {model:id,...(id===haiku?{thinking:{type:'disabled'}}:
      id===sonnet?{thinking:{type:'adaptive'}}:{}),
      ...(id===sonnet||config?{output_config:{...(id===sonnet && {effort:'low'}),...config}}:{})};
  }
  function control(options){
    const store=collaborationStore(options);
    const refresh=async()=>accept((await store.update(key,upgrade)).value);
    async function save({version,assignments,undo}){
      if(!Number.isSafeInteger(version)||(!undo&&!valid(assignments)))return null;
      const result=await store.update(key,p=>{
        if((p?.version||0)!==version)return null;
        const next=undo?p?.previous:assignments;
        return valid(next)?{assignments:next,previous:p?.assignments||defaults}:null;
      });
      return result.changed?accept(result.value):null;
    }
    async function start(){
      const sync=()=>refresh().catch(()=>console.warn('Model settings refresh unavailable'));
      await sync();
      clearInterval(timer);
      timer=setInterval(sync,30000);
      timer.unref();
    }
    return {refresh,save,start,stop:()=>clearInterval(timer)};
  }
  return {model,claude,control};
}
module.exports={...registry(),registry};
