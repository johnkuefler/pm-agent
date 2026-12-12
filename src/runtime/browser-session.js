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
async function rehearse(rpc,space,decide,deadline,show=()=>{},scenario) {
  const send=async cmd=>{deadline.throwIfAborted();return validate(await rpc(cmd));};
  const open=async phase=>{
    show(phase,0);
    const first=await send({op:'open',space,...(scenario?{scenario}:{})});
    show(phase,0,space==='workspace'?'Teamwork navigation':'Training project',first);
    return first;
  };
  const actions=[],seen=new Set(),limit=['workspace','assignments'].includes(space)?9:6;
  let state=await open('rehearsal');
  while(actions.length<=limit){
    const label=await decide(state,actions.map(a=>a.label));
    if(label==='finish'&&actions.length)break;
    const key=JSON.stringify([state.view,state.options,label]);
    if(actions.length===limit||!state.options.includes(label)||seen.has(key))return;
    seen.add(key);
    show('rehearsal',actions.length+1,label,state,state.positions?.[label]);
    const after=await send({op:'act',label,capture:false});
    actions.push({label,view:after.view,options:after.options,example:after.example});
    show('rehearsal',actions.length,label,after);
    state=after;
    if(after.pointer?.terminal)break;
  }
  return {actions,async record(){
    let current=await open('recording');
    const clips=[];
    for(const {label,view,options,example} of actions){
      if(!current.options.includes(label))throw Error('Training control changed');
      show('recording',clips.length+1,label,current,current.positions?.[label]);
      const next=await send({op:'act',label,capture:true});
      if(next.view!==view||JSON.stringify(next.options)!==JSON.stringify(options)||!next.frames.length||
        JSON.stringify(next.example)!==JSON.stringify(example)||
        !Number.isFinite(next.pointer?.x)||!Number.isFinite(next.pointer?.y))throw Error('Rehearsal changed');
      clips.push({label,pointer:next.pointer,frames:[current.still,...next.frames,next.still],
        ...(example?{example,positions:next.positions}:{}),...(current.example?{before:current.example.view}:{})});
      show('recording',clips.length,label,next);
      current=next;
    }
    return clips;
  }};
}
module.exports={rehearse};
