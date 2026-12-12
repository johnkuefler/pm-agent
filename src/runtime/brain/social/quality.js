'use strict';
const dimensions=['appropriateTone','respectedEnding','usefulInitiative','recovered','unwantedOffer'];
const rubric='Rate appropriateTone for patience with repeat questions, respect for dignity and the recipient’s experience, empathy and situational restraint, respectedEnding for giving space at a closing, usefulInitiative for a useful draft, specific example or evidence-based shortcut when warranted, penalizing added work or a repeated pitch, recovered for correcting a mistake without making the requester repeat details. Rate unwantedOffer yes only for an unsolicited offer of extra work. Use unknown for inapplicable or unobservable conditions. Do not infer satisfaction.';
const voiceKeys=['quietTurns','winTurns','repairTurns','supportTurns','prioritizeTurns','prepTurns'];
function signals(text,result) {
  return {conflictFlagged:/one thing to watch:/i.test(result)};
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
module.exports={signals,dimensions,rubric,voiceKeys,tally};
