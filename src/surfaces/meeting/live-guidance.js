'use strict';

// State lives on the approved share. Stopping a presentation cannot seed
// the next one, even if the same person presents again.
function coach(share,decision,turn,financial,now=Date.now()){
  if(!share || !share.view)return;
  if(decision.screen==='stop' || decision.move==='close'){
    delete share.goal;
    return;
  }
  if(!['guide','watch'].includes(decision.screen) || decision.move!=='work' || !turn ||
    financial(turn) || ['thinking','unfinished'].includes(decision.detail))return;
  share.goal={mode:decision.screen,request:turn.slice(-400),last:share.view,until:now+600000};
}
function guidance(share,now=Date.now()){
  if(!share?.goal || share.goal.until<=now)return;
  const {mode,request,last}=share.goal;
  return {mode,request,last};
}
function observation(share,view,notice,available,speak,now=Date.now()){
  share.view=view;
  const goal=share.goal;
  if(!goal || goal.until<=now || goal.last===view || !available())return;
  if(!['progress','risk','done'].includes(notice) || now<(share.nextCue||0))return;
  if(goal.mode==='watch' && notice==='progress')return;
  goal.last=view;
  share.nextCue=now+10000;
  if(notice==='done')delete share.goal;
  const cue=notice==='done'?'Confirm only the visible result and finish.':
    notice==='risk'?'Point out the specific visible conflict or obstacle briefly.':
    'Give just the next visible step toward their stated goal, then wait.';
  speak('The presenter requested ongoing guidance. '+cue+
    ' No filler. Use only the current picture and their request. Do not claim a save, approve an action, or infer anything hidden.');
}
function reference(share,decision){
  const subject=decision?.visibleSubject;
  if(typeof subject!=='string'||!subject.trim()||subject.length>100||!share?.view?.includes(subject))return;
  return subject;
}
module.exports={coach,guidance,observation,reference};
