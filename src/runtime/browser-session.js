'use strict';

// The planner can only choose a currently offered control. Rehearsal
// never doubles as the recording and a changed UI cancels the replay.
function validate(s) {
  if(!Array.isArray(s.options)||s.options.length>30||!s.options.every(v=>typeof v==='string'&&v.length<=80)||
      !Array.isArray(s.frames)||s.frames.length>7||
      ![s.still,...s.frames].every(f=>typeof f==='string'&&f.length<400000&&f.startsWith('/9j/')))
    throw Error('Invalid observation');
  return s;
}
async function rehearse(rpc,space,decide,deadline) {
  const send=async cmd=>{deadline.throwIfAborted();return validate(await rpc(cmd));};
  const open=()=>send({op:'open',space});
  const actions=[],seen=new Set();
  let state=await open();
  while(actions.length<=6){
    const label=await decide(state,actions.map(a=>a.label));
    if(label==='finish'&&actions.length)break;
    const key=JSON.stringify([state.view,state.options,label]);
    if(actions.length===6||!state.options.includes(label)||seen.has(key))return;
    seen.add(key);
    const after=await send({op:'act',label,capture:false});
    actions.push({label,view:after.view,options:after.options});
    state=after;
    if(after.pointer?.terminal)break;
  }
  return {actions,async record(){
    let current=await open();
    const clips=[];
    for(const {label,view,options} of actions){
      if(!current.options.includes(label))throw Error('Training control changed');
      const next=await send({op:'act',label,capture:true});
      if(next.view!==view||JSON.stringify(next.options)!==JSON.stringify(options)||!next.frames.length||
        !Number.isFinite(next.pointer?.x)||!Number.isFinite(next.pointer?.y))throw Error('Rehearsal changed');
      clips.push({label,pointer:next.pointer,frames:[current.still,...next.frames,next.still]});
      current=next;
    }
    return clips;
  }};
}
module.exports={rehearse};
