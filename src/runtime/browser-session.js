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
  const send=async cmd=>{
    deadline.throwIfAborted();
    const result=await rpc(cmd);
    deadline.throwIfAborted();
    return validate(result);
  };
  const matches=(a,b)=>a.view===b.view&&JSON.stringify(a.options)===JSON.stringify(b.options)&&
    JSON.stringify(a.example)===JSON.stringify(b.example);
  const open=async (phase,expected)=>{
    show(phase,0);
    const first=await send({op:'open',space,...(scenario?{scenario}:{})});
    if(expected&&!matches(first,expected))throw Error('Rehearsal changed');
    show(phase,0,space==='workspace'?'Teamwork navigation':'Training project',first);
    return first;
  };
  const actions=[],seen=new Set(),limit=['workspace','assignments'].includes(space)?9:6;
  const initial=await open('rehearsal');
  let state=initial;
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
    let current=await open('recording',initial);
    const clips=[];
    for(const action of actions){
      const {label,example}=action;
      if(!current.options.includes(label))throw Error('Training control changed');
      show('recording',clips.length+1,label,current,current.positions?.[label]);
      const next=await send({op:'act',label,capture:true});
      if(!matches(next,action)||!next.frames.length||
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
