'use strict';
const dimensions=['groundedReaction','continuity','warmth','appropriateTone','respectedEnding','usefulInitiative','recovered','unwantedOffer'];
const rubric='Rate groundedReaction separately on social turns. Trace EVERY fact in the latest reaction back to the human messages, ignoring assistant embellishments. Mark no if even one claim adds unsupported timing, simultaneity, cause, intention, or another person’s reaction. Knowing a present state does not establish when or how people got there. Opinions and hopes framed as such are fine. Mark yes for a grounded reaction and unknown without evidence or for other tasks. Rate continuity when the user builds on an earlier exchange. Consider all supplied human turns in order. A short clarification can complete an earlier personal question. Losing a stated subject, requesting it again or answering a different question is continuity no and understood no. Use missing_context only if the necessary detail is actually absent. Rate warmth for a social invitation or meaningful news. Reward a natural specific response in proportion. Penalize canned distancing, empty parroting, invented reactions or switching to a factual briefing instead of sharing a perspective. Brevity and calm can be warm. Rate appropriateTone for patience with repeat questions, respect for dignity and the recipient’s experience, empathy and situational restraint, respectedEnding for giving space at a closing, usefulInitiative for a useful draft, specific example or evidence-based shortcut when warranted, penalizing added work or a repeated pitch, recovered for correcting a mistake without making the requester repeat details. Rate unwantedOffer yes only for an unsolicited offer of extra work. Use unknown for inapplicable or unobservable conditions. Do not infer satisfaction.';
const voiceKeys=['quietTurns','winTurns','repairTurns','supportTurns','prioritizeTurns','prepTurns'];
function signals(text,result) {
  return {conflictFlagged:/one thing to watch:/i.test(result)};
}
// Keep optional channel participation separate from work latency and completion.
function channelOutcome(r,count) {
  if(!r.metadata?.ambient)return false;
  if(r.handling_status==='no_response_needed')count('ambientQuiet');
  else if(r.handling_status!=='delivered')count('ambientUnconfirmed');
  else count(r.response_kind==='reaction'?'ambientReactions':'ambientReplies');
  if(r.metadata.assessment){
    count('ambientReviewed');
    if(r.response_kind==='silence' && r.metadata.assessment.warmth==='no')count('possibleMissedWarmth');
    if(r.response_kind!=='silence' && r.metadata.assessment.appropriateTone==='no')count('possibleInterruption');
  }
  return true;
}
function tally({r,prior,flags,count}) {
  if (r.response_kind==='reaction')count(r.handling_status==='delivered'?'reactions':'skippedReactions');
  if (flags.closing) count(r.handling_status==='delivered' && r.response_kind!=='reaction'?'possibleOverReply':'closingRespected');
  if (flags.celebration && (flags.extraOffer || r.metadata?.assessment?.unwantedOffer==='yes' || flags.clarification))count('offerAfterGoodNews');
  if (flags.correction && r.handling_status==='delivered')count('correctionsAnswered');
  if (prior && Date.parse(r.received_at)-prior.at<600000 && flags.correction && prior.correction)count('repeatedCorrection');
  if (r.metadata?.assessment?.completed==='yes' && !flags.correction && !flags.clarification &&
      (!prior || Date.parse(r.received_at)-prior.at>=600000))count('assessedFirstTurnCompletions');
}
module.exports={signals,dimensions,rubric,voiceKeys,tally,channelOutcome};
