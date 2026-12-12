'use strict';

const {keyFor}=require('../../collaboration-store');
const {enabled}=require('./policy');

// Quiet requests survive provider retries and restarts. Keep only timestamps,
// never the reason for the request or the conversation itself.
function participation({store,avoidHumor,clock=Date.now}) {
  const key=(team,channel,thread)=>keyFor('socialpause',[team,channel,thread]);
  async function quiet(team,channel,thread) {
    if (!enabled() || !team || !thread) return false;
    return (await store.read(key(team,channel,thread)))?.expires>clock();
  }
  async function pause(team,channel,thread) {
    if(enabled() && team && thread) await store.update(key(team,channel,thread),()=>({expires:clock()+3600000}));
  }
  async function limited(team,user,channel,thread) {
    try { return await quiet(team,channel,thread) || await avoidHumor(team,user); }
    catch { return true; }
  }
  function mayRespond(prior,bot,ts) {
    if(!enabled())return true;
    const own=prior.filter((m,i)=>m.user===bot && Number(ts)-Number(m.ts)<90
      && !prior[i-1]?.text?.includes('<@'+bot+'>'));
    return own.length<3;
  }
  return {quiet,pause,limited,mayRespond};
}

// Decode the existing thread model's decision. Only these response formats
// may reach the existing audience checks, safety filters and delivery claim.
function socialReply(decision) {
  if (enabled() && decision==='REACT tada')return {emoji:'tada'};
  if (enabled() && decision==='REACT heart')return {emoji:'heart'};
  if (enabled() && /^CARE\s/.test(decision))return {line:decision.slice(5),care:true};
  if (!/^REPLY[\s:]/.test(decision))return null;
  return {line:decision.replace(/^REPLY[:\s]+/,'')};
}
module.exports={participation,socialReply};
