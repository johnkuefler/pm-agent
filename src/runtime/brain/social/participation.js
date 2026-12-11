'use strict';

const {keyFor}=require('../../collaboration-store');
const {enabled,classify,offer}=require('./policy');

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

function socialReply(decision,text) {
  const kind=classify(text);
  if (enabled() && ['close','pause'].includes(kind))return null;
  if (enabled() && decision==='REACT tada' && kind==='win')return {emoji:'tada'};
  if (enabled() && decision==='REACT heart' && /\b(?:you|your|nora)\b/i.test(text)
    && /\b(?:awesome|best|amazing|love|rock|lifesaver|nailed)\b/i.test(text) && !/[?]/.test(text))return {emoji:'heart'};
  if (enabled() && /^CARE\s/.test(decision) && kind==='support' && !/[?]/.test(decision) && !offer.test(decision))
    return {line:decision.slice(5),care:true};
  if (!/^REPLY[\s:]/.test(decision) || enabled() && (kind!=='work' || offer.test(decision)
    || /\b(?:death|died|sick|laid off|let go|overwhelmed|fired me|bereavement|family emergency|i'm struggling|serious|frustrated)\b/i.test(text)))return null;
  return {line:decision.replace(/^REPLY[:\s]+/,'')};
}
module.exports={participation,socialReply};
