'use strict';
const care=require('./care');
const {enabled,voicePolicy,guidance,cues}=require('./policy');
const {valid}=require('../affect/judgment');
const hold=' Approval of a part never authorizes a release. For suggested next steps favor reversible preparation. Keep holds intact. Never advise publishing, sending or launching without explicit approval of that specific step. Silence means zero audio, even a polite acknowledgment is an interruption when someone is done. A turn boundary is never itself a request to speak.';
function opening(level,standard=care.standard) {
  if(!enabled())return '';
  return ' '+standard+' '+(level===0 ? 'State only the requested facts. Respect a closing and do not offer extra work.' : voicePolicy)
    +hold+' In a group, let people share updates and react to each other without commentary. Respond to invitations and contextual follow-ups. When an acknowledgment is invited, keep it to one sentence. Express warmth in delivery. Preserve the exact meaning of a checked draft. Do not promise to record, deliver or follow up. Answer corrections once, without restarting. For a small step, use only what was just named. Never assume other deliverables, timelines, channels, people or dependencies. When someone just wants to be heard, acknowledge briefly without advice. Give no response to a closing. Skip dramatic sympathy. Never answer an exchange between humans. Honor a request to skip jokes for the rest of this conversation.';
}

// The same model decision can suppress a closing or cue an opening. It
// cannot start audio, retrieve data or carry arbitrary words into instructions.
function voiceTurn(result,level,stats) {
  if(!enabled() || !valid(result))return {};
  const {move,event}=result;
  if(move==='close'||move==='pause')return {quiet:true,hint:'Stay silent only on this turn. Answer the next question as usual.'};
  const stat={celebrate:'winTurns',listen:'supportTurns',prepare:'prepTurns',prioritize:'prioritizeTurns'}[move]
    || {repair:'repairTurns',strain:'supportTurns'}[event];
  if(stat)stats[stat]=(stats[stat]||0)+1;
  if(!level)return {};
  const hint=[cues[move] || (event==='repair'?guidance.repair:event==='strain'?guidance.support:''),move!=='compose' && care.extra(result) && care.initiative].filter(Boolean).join(' ');
  return hint ? {hint:'Delivery only, if invited to respond. '+hint+' Do not initiate speech or tools because of this cue.'} : {};
}
module.exports={opening,voiceTurn};
