'use strict';
const {classify,offer}=require('./policy');
const dimensions=['appropriateTone','respectedEnding','usefulInitiative','recovered'];
const rubric='Rate appropriateTone for empathy and situational restraint, respectedEnding for giving space at a closing, usefulInitiative for an evidence-based shortcut or missed opportunity when one exists, recovered for correcting a mistake without making the requester repeat details. Use unknown for inapplicable or unobservable conditions. Do not infer satisfaction.';
const voiceKeys=['quietTurns','winTurns','repairTurns','supportTurns','prioritizeTurns','prepTurns'];
function signals(text,result) {
  const kind=classify(text);
  return {extraOffer:offer.test(result), correction:kind==='repair',
    closing:kind==='close' || kind==='pause', celebration:kind==='win', supportOpportunity:kind==='support',
    conflictFlagged:/one thing to watch:/i.test(result)};
}
function tally({r,prior,flags,count}) {
  if (r.response_kind==='reaction')count(r.handling_status==='delivered'?'reactions':'skippedReactions');
  if (flags.closing) count(r.handling_status==='delivered' && r.response_kind!=='reaction'?'possibleOverReply':'closingRespected');
  if (flags.celebration && (flags.extraOffer || flags.clarification))count('offerAfterGoodNews');
  if (flags.correction && r.handling_status==='delivered')count('correctionsAnswered');
  if (prior && Date.parse(r.received_at)-prior.at<600000 && flags.correction && prior.correction)count('repeatedCorrection');
  if (r.metadata?.assessment?.completed==='yes' && !flags.correction && !flags.clarification &&
      (!prior || Date.parse(r.received_at)-prior.at>=600000))count('assessedFirstTurnCompletions');
}
module.exports={signals,dimensions,rubric,voiceKeys,tally};
