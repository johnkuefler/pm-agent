'use strict';
const {enabled,classify,voicePolicy,guidance}=require('./policy');
const {socialControl}=require('../affect/social');
const {affectPolicy}=require('../affect/policy');
const {profiles}=require('../emotion');

const hold=' Approval of a part never authorizes a release. For suggested next steps favor reversible preparation. Keep holds intact. Never advise publishing, sending or launching without explicit approval of that specific step.';
function opening(level) {
  if(!enabled())return '';
  return ' '+(level===0 ? 'State only the requested facts. Respect a closing and do not offer extra work.' : voicePolicy)
    +hold+' When someone just shares good news with you, stop after one short sentence. Never add a question, advice, next steps or backstory about how long it took. Answer corrections once, without restarting. For a small step, use only what was just named. Never assume other deliverables, timelines, channels, people or dependencies. Skip dramatic sympathy. Never answer an exchange between humans. Honor a request to skip jokes for the rest of this conversation.';
}

// Recognition may split "no reply needed" at the acoustic turn boundary.
// Only a closing is allowed to cancel audio after that boundary.
function explicitClose(text) {
  const s=text.trim().toLowerCase().replace(/[’']/g,'').replace(/[.,!…\s-]+/g,' ').trim();
  if(!enabled() || !s || s.includes('?'))return false;
  const tail=s.replace(/^(?:(?:hey )?nora )?(?:ok(?:ay)? )?(?:(?:thanks|thank you)(?: nora)? )?/,'');
  if (/^thats (?:it|all) no\b/.test(tail)) {
    const ending=tail.slice(tail.indexOf('no'));
    if(['no reply needed','no response needed'].some(phrase=>phrase.startsWith(ending)))return true;
  }
  return /^(?:thats (?:it|all) )?(?:no (?:reply|response)(?: (?:is )?(?:needed|required|necessary))?|dont (?:answer|respond|reply)|no need to (?:reply|respond|answer))(?: please| thanks)?$/.test(tail);
}

// The audio clock owns turn boundaries. Select only fixed hints, never relay
// words as instructions or persist who was distressed. No round trip on speech.
function voiceTurn(text,level,stats) {
  if(!enabled() || !text.trim())return {};
  const s=text.replace(/^(\s*(?:hey )?nora[,!. ]+)?/i,'').replace(/\s+/g,' ').trim();
  const kind=classify(s);
  const stop=/^(?:please )?(?:(?:thanks|thank you)[,.! ]+(?:nora[,.! ]+)?(?:that['’]?s all[,.! ]+)?)?(?:no (?:reply|response) (?:needed|required)|don['’]?t (?:answer|respond|reply)|that['’]?s all[, ]+thanks|that['’]?s (?:it|all)|i['’]?ll take it from here)[.! ]*$/i.test(s);
  if(stop || explicitClose(s) || kind==='pause' || (kind==='close' && /^(?:thanks|thank you|all set|perfect[, ]+thanks|that['’]?s (?:it|all))[.! ]*$/i.test(s))) {
    stats.quietTurns=(stats.quietTurns||0)+1;
    return {quiet:true,hint:kind==='pause'?'Skip humor for the rest of this conversation. Stay silent only on this turn.':'This turn closes the exchange. Stay silent only on this turn. Answer the next question as usual.'};
  }
  if(!['support','win','repair','prioritize','prep'].includes(kind))return {};
  const key=kind+'Turns';
  stats[key]=(stats[key]||0)+1;
  const control=socialControl({expression:()=>profiles[level],policy:()=>affectPolicy(level)});
  const hint=!control.current().level && ['support','win'].includes(kind) ? 'Keep the response factual, short and neutral. Do not offer extra work.' : guidance[kind];
  return {hint:'Only if addressed, for this completed turn: '+hint+' Respect all voice, lookup and permission rules. Do not initiate speech because of this hint.'};
}
module.exports={opening,voiceTurn,explicitClose};
