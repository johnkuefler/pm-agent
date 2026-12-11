'use strict';
const advice=require('../social/policy');
const {profiles}=require('../emotion');

// This is a consumer of Nora's existing affect map. It owns no temperature,
// personal score, provider session, message history, tool or delivery channel.
function socialControl({expression,policy}) {
  function current(profile={}) {
    const control=expression?.() || profiles[0];
    const rules=policy();
    const neutral=!control.level || !rules.on('pleasure') && !rules.on('calm') && !rules.on('guilt');
    const plain=profile.humor==='off' || profile.tone==='direct';
    return {level:neutral?0:control.level,plain,banter:!neutral && !plain && control.allowBanter,
      celebrate:!neutral && rules.on('pleasure'),repair:!neutral && rules.on('guilt'),
      steady:!neutral && rules.on('calm')};
  }
  function plan(text,profile={},recent=[]) {
    const state=current(profile);
    const decision=advice.plan(text,profile,recent);
    if (!advice.enabled())return decision;
    const hints=[decision.hint];
    if (!state.level) {
      hints[0]=decision.kind==='win'?'Acknowledge the reported fact neutrally in one clause. No praise or offer.':
        decision.kind==='support'?'Give one factual, manageable next step only if asked. No emotional reaction.':decision.hint;
      hints.push(profiles[0].instruction+' Only suggest reversible steps. Never infer permission to publish from a partial approval.');
    } else if (state.plain) hints.push('The current speaker prefers no humor. This applies even when directly tagged.');
    else if (decision.kind==='win' && state.celebrate)
      hints.push(state.level>=7?'Celebrate the specific outcome with energy.':'Let the good news stand. Do not invent a consequence.');
    else if (decision.kind==='repair' && state.repair)
      hints.push('If you misread the request, acknowledge that once and fix it. Never blame the requester.');
    else if (decision.kind==='support' && state.steady)
      hints.push('Stay steady even at high intensity. Skip cheerful spin, diagnosis and forced optimism.');
    return {...decision,...state,hint:hints.join(' ')};
  }
  function finish(text,reply,decision,wrote) {
    const result=advice.finish(text,reply,decision,wrote);
    if(wrote || !advice.enabled())return result;
    if(!decision.level && decision.kind==='win' && decision.conversational)return 'Understood.';
    if (!decision.banter && /^\[react:/i.test(result))return '[silence]';
    if (decision.kind==='win' && decision.conversational && result==='[silence]')return 'Glad that came through!';
    return result;
  }
  return {plan,finish,current};
}
module.exports={socialControl};
