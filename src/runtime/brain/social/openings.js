'use strict';

const {enabled}=require('./policy');

// Rank only verified free intervals. Do not create a preference-shaped search
// window that would hide all the genuinely available times on a busy day.
function recommend({slots,busy,zone,profile={},text=''}) {
  if (!enabled() || !slots.length || /\b(?:earliest|asap|first available|soonest|right away|next available)\b/i.test(text))
    return slots.slice(0,3);
  const explicit=/\b(?:morning|afternoon|evening|am|pm|before|after|between|at \d+|\d+\s*[ap]m)\b/i.test(text);
  const preference=!explicit && profile.schedule;
  const local=new Intl.DateTimeFormat('en-US',{timeZone:zone,hourCycle:'h23',hour:'numeric',day:'numeric',month:'numeric'});
  const scored=slots.map((slot,index)=>{
    const s=Date.parse(slot.start),e=Date.parse(slot.end);
    const {month,day,hour}=Object.fromEntries(local.formatToParts(s).map(p=>[p.type,p.value]));
    const buffer=busy.every(([a,b])=>a>=e+10*60000 || b<=s-10*60000);
    return {slot,index,day:month+'/'+day,buffer,preferred:preference && preference===(Number(hour)<12?'morning':'afternoon')};
  });
  const firstDay=scored[0].day;
  const score=v=>(v.preferred?4:0)+(v.day===firstDay?2:0)+(v.buffer?1:0);
  scored.sort((a,b)=>score(b)-score(a)||a.index-b.index);
  return scored.slice(0,3).map(v=>v.slot);
}
function optionsFor(text, profile) {
  return enabled() && !/\b(?:only one|just one|one option|best (?:time|slot)|earliest)\b/i.test(text)
    && (profile?.choice==='options' || /\b(?:a couple|two (?:times|slots|options)|options|alternatives)\b/i.test(text));
}
module.exports={recommend,optionsFor};
