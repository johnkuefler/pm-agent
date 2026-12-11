'use strict';
const {classify,enabled,guidance}=require('./policy');
const isPrep=q=> enabled() && classify(q)==='prep';
function briefGuidance(q) {
  if(!enabled())return '';
  if(isPrep(q))return guidance.prep+' Use dated notes only as historical evidence. If no meeting is supplied, say you only have project records and identify one documented discussion point.';
  return q ? '' : 'Prefer an explicitly documented blocker or pending decision over routine activity if present. Never infer urgency or a blocker from a deadline alone.';
}
// Prefer explicit workflow state in a fresh scoped sample over an inferred risk.
// Text and titles from connectors stay in the ordinary cited synthesis path.
function riskNote(evidence, summary, last, profile) {
  if(!enabled() || profile?.initiative==='minimal' || /\bblocked\b/i.test(summary.text))return null;
  const i=evidence.findIndex(s=>s.type==='teamwork' && s.blocked===true);
  if(i<0 || summary.refs.length>=3 && !summary.refs.includes(i))return null;
  const s=evidence[i];
  const marker=String(s.key);
  if(last?.warning===marker && last.warningUntil>Date.now())return null;
  return {text:summary.text+' One thing to watch: Teamwork lists a blocked task in the records I checked.',
    refs:[...new Set([...summary.refs,i])],warning:marker};
}
module.exports={isPrep,briefGuidance,riskNote};
