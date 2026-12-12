'use strict';
const {enabled,guidance}=require('./policy');
// Preserve explicit meeting-prep commands for the existing briefing service.
const isPrep=q=>enabled() && /\b(?:prep(?:are)? (?:me |us )?for|before (?:my|our|the|a) (?:next )?(?:call|meeting|check-in)|talking points for|meeting prep)\b/i.test(q);
function briefGuidance(q) {
  if(!enabled())return '';
  if(isPrep(q))return guidance.prep+' Use dated notes only as historical evidence. If no meeting is supplied, say you only have project records and identify one documented discussion point. Give two short sentences. Cite only the one or two records used, in refs.';
  return q ? '' : 'Prefer an explicitly documented blocker or pending decision over routine activity if present. Never infer urgency or a blocker from a deadline alone.';
}
function prepEvidence(pages) {
  // Keep the latest meeting, live work and a distinct supporting source where available.
  const sorted=[...pages].sort((a,b)=>Number(b.type==='meeting')-Number(a.type==='meeting') ||
    Number(b.type==='teamwork')-Number(a.type==='teamwork') || (b.at||0)-(a.at||0));
  const distinct=sorted.filter((s,i)=>sorted.findIndex(p=>p.type===s.type)===i);
  return [...new Set([...distinct,...sorted])].slice(0,3);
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
module.exports={isPrep,briefGuidance,riskNote,prepEvidence};
