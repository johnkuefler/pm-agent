'use strict';

const {createHmac,randomBytes}=require('node:crypto');

// These comparisons find things worth inspecting. A shared word, number or
// citation is never proof that the answer is correct.
const common=new Set('the this that these those they them their and but for with have has had are was were will would from into what when where who how could should your you our its can does just about there here then also really make sure'.split(' '));
const visible=text=>text.toLowerCase().replace(/<[^>]+>|https?:\/\/\S+/g,' ');
function tokens(text) {
  const words=visible(text).match(/[\p{L}\p{N}]+/gu)||[];
  return words.filter(w=>!common.has(w) && (w.length>2 || /^\d+$/.test(w)));
}
const terms=text=>new Set(tokens(text));
function overlap(a,b) {
  let n=0;
  for(const word of a)if(b.has(word))n++;
  return n;
}
function repeats(a,b) {
  return Math.min(a.size,b.size)>=4 && overlap(a,b)/Math.max(a.size,b.size)>=0.75;
}
// Keep a cited date together. A day from one row and a month from another
// cannot support a new date. Only a source with a year supports both forms.
const months=new Map([['sept',9]]);
'january february march april may june july august september october november december'.split(' ').forEach((name,i)=>{
  months.set(name,i+1).set(name.slice(0,3),i+1);
});
const counts='zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' ');
const tens='twenty thirty forty fifty sixty seventy eighty ninety'.split(' ');
const countWords=new RegExp('\\b(?:('+tens.join('|')+')(?:[ -]('+counts.slice(1,10).join('|')+'))?|('+
  counts.join('|')+'))\\b(?:[ -](hundred|thousand|million|billion|trillion|point)\\b)?','g');
function comparisonTerms(text,reference=false) {
  const values=new Set();
  const date=(match,month,day,year='')=>{
    const m=months.get(month)||Number(month);
    if(!(m>=1 && m<=12 && day>=1 && day<=31))return match;
    const md='@'+m+'/'+Number(day)+'/';
    values.add(md+year);
    if(reference && year)values.add(md);
    return ' ';
  };
  const prose=visible(text)
    .replace(/\b(\d{1,2}:\d\d)(?=\s*(?:to|[-\u2013])\s*\d{1,2}:\d\d\s*utc\b)/g,'$1 utc')
    // Compare one UTC instant at the precision stated. Never combine hours
    // and minutes from two different runs or count them as quantities.
    .replace(/(?:\b|(?<=\d)t)([01]?\d|2[0-3]):([0-5]\d)(?::([0-5]\d)(\.\d+)?)?(?:z|\s*utc)\b/g,(_,hour,minute,second,fraction)=>{
      const time='@utc/'+Number(hour)+':'+minute;
      if(reference || !second)values.add(time);
      if(second && (reference || !fraction))values.add(time+':'+second);
      if(fraction)values.add(time+':'+second+fraction);
      return ' ';
    })
    .replace(/\b(\d{4})-(\d{1,2})-(\d{1,2})(?!\d)/g,(s,y,m,d)=>date(s,m,d,y))
    .replace(/\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/g,(s,m,d,y)=>date(s,m,d,y))
    .replace(/\b([a-z]{3,9})\.? +(\d{1,2})(?:st|nd|rd|th)?\b(?:,? +(\d{4})\b)?/g,(s,m,d,y)=>date(s,m,d,y))
    .replace(/\b(\d{1,2})(?:st|nd|rd|th)? +([a-z]{3,9})\b\.?(?:,? +(\d{4})\b)?/g,(s,d,m,y)=>date(s,m,d,y))
    // Compare small English counts as units. Never treat "two hundred" as two.
    .replace(countWords,(s,ten,unit,small,scale)=>scale?s:String(small?counts.indexOf(small):
      (tens.indexOf(ten)+2)*10+(unit?counts.indexOf(unit):0)))
    .replace(/(?<![\p{L}\p{N}_])(-?)(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?\b/gu,(_,sign,whole,part='')=>{
      const fraction=part.replace(/0+$/,'');
      values.add('#'+sign+whole.replaceAll(',','')+(fraction?'.'+fraction:''));
      return ' ';
    });
  for(const word of tokens(prose))values.add(word);
  return values;
}
function divergence(answer,reference,spoken=false) {
  const a=comparisonTerms(answer),b=comparisonTerms(reference,true);
  if(!a.size || !b.size)return null;
  const shared=overlap(a,b);
  const changedNumber=[...a].some(w=>/^[#@]/.test(w) && !b.has(w));
  const negative=text=>/\b(?:no|not|never|cannot|without)\b|n['’]t\b/i.test(text);
  return changedNumber || shared===0 || (spoken && (shared/a.size<0.35 || negative(answer)!==negative(reference)));
}

// Compare with only the already authorized citations, while they are available.
// Pass one boolean through delivery, never a page or an additional copy of it.
function sourceCheck(text,records) {
  try {
    if(!records.length)return {};
    const mismatch=divergence(text,records.slice(0,3).join('\n').slice(0,30000));
    return mismatch===null ? {} : {sourceMismatch:mismatch};
  } catch {return {};}
}

function scopedChecks(financial,now=Date.now) {
  // One short-lived keyed sketch per destination. Nothing recoverable is
  // written to the log, including for replies omitted from saved history.
  const previous=new Map(),secret=randomBytes(32);
  const digest=s=>createHmac('sha256',secret).update(s).digest('hex');
  return (origin,message,observation={})=>{
    try {
      if(typeof message!=='string'||!message.trim()||message.length>4500||financial(message)||
        /password|passcode|secret|authorization|api key|token|[?&]pwd=|\b[a-f\d]{24,}\b/i.test(message))return {};
      const flags={};
      if(typeof observation.sourceMismatch==='boolean'){
        flags.scopedChecked=true;
        flags.sourceCompared=true;
        flags.sourceConcern=observation.sourceMismatch;
      }
      const {team,user,channel,thread,direct}=origin;
      if(!team || !user || !channel || (!direct&&!thread) || !observation.revision)return flags;
      const key=digest(JSON.stringify([team,user,channel,thread||null]));
      const scope=digest(String(observation.revision));
      const at=now();
      for (const [k,v] of previous)if(v.until<=at)previous.delete(k);
      const last=previous.get(key);
      const sequence=tokens(message).slice(0,96).map(w=>digest(w.replace(/^(.{4,}?)(?:ing|s)$/,'$1')));
      const words=new Set(sequence);
      if(words.size<4){previous.delete(key);return flags;}
      flags.scopedChecked=true;
      const pairs=new Set(sequence.slice(1).map((word,i)=>sequence[i]+word));
      if(last?.scope===scope) {
        flags.scopedPair=true;
        flags.scopedRepeat=repeats(words,last.words) || (overlap(pairs,last.pairs)>=3 &&
          overlap(words,last.words)/Math.max(words.size,last.words.size)>=0.4);
      }
      previous.delete(key);
      if(previous.size>=128)previous.delete(previous.keys().next().value);
      previous.set(key,{scope,words,pairs,until:at+3600000});
      return flags;
    }catch{return {};}
  };
}

const scopedKeys=['scopedChecked','scopedPair','scopedRepeat','sourceCompared','sourceConcern',
  'guideReply','guideFollowup','guideGap'];
const voiceKeys=['captioned','captionPairs','captionRepeats','lookupCompared','lookupDiverged','voiceSources','voiceSourceConcerns'];
function voiceChecks(stats) {
  let active=false, audio=false, caption='', target, prior;
  const add=k=>{stats[k]=(stats[k]||0)+1;};
  function clear() {active=audio=false;caption='';target=null;}
  function reset() {clear();prior=null;}
  function finish(interrupted=false) {
    try {
      if(!active || !audio || interrupted || !caption.trim() || caption.length>1600){prior=null;return;}
      add('captioned');
      const current=terms(caption);
      if(prior && Math.min(current.size,prior.size)>=4){
        add('captionPairs');
        if(repeats(current,prior))add('captionRepeats');
      }
      prior=current;
      if(!target)return;
      const mismatch=divergence(caption,target.text,true);
      if(mismatch===null)return;
      add('lookupCompared');
      if(mismatch)add('lookupDiverged');
      if(typeof target.sourceMismatch==='boolean'){
        add('voiceSources');
        if(target.sourceMismatch)add('voiceSourceConcerns');
      }
    }catch{prior=null;}finally{clear();}
  }
  return {reset,finish,
    start(){active=true;},
    submit(text,sourceMismatch){
      // Drop any spoken progress before the actual answer.
      caption='';audio=false;
      target=typeof text==='string' ? {text,sourceMismatch} : null;
    },
    delivered(event,audible){
      if(!active)return;
      if(audible)audio=true;
      if(event.type==='session.output_transcript.delta' && typeof event.delta==='string' && caption.length<=1600)
        caption+=event.delta.slice(0,1601);
    }};
}
module.exports={sourceCheck,scopedChecks,voiceChecks,voiceKeys,scopedKeys};
