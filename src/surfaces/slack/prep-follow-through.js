'use strict';

const {norm}=require('../../runtime/brain/agency-directory');
const {object}=require('./tutorial/browser');

// Similar wording can find related work. Only an explicit reference, a
// verified receipt or a unique quoted title can identify a specific task.
const terms=s=>new Set(norm(s).split(' ').filter(w=>(w.length>3||/^ads?$/.test(w))&&
  !/^(?:that|there|about|task|work|with|from|this|have|will|going|make|need|review|update|team|check|after|before|next|project|client|should|look|more|into|over|same|call|email|last|first|again|meeting|just|then|when|would|like|some|other|come|give|they|them|today|tomorrow)$/.test(w))
  .map(w=>w.replace(/s$/,'').replace(/(creat)(?:ive|ion)$/,'$1').replace(/(test)ing$/,'$1')));
const overlap=(a,b)=>{
  const words=terms(b);
  return [...terms(a)].filter(w=>words.has(w)).length;
};
const includes=(text,name)=>(' '+norm(text)+' ').includes(' '+norm(name)+' ');
function followThrough(meeting,rows,safe){
  const direct=[],options=[],used=new Set();
  if(!meeting)return {direct,options};
  const unique=rows.filter(p=>rows.filter(r=>r.task.id===p.task.id).length===1);
  const titles=unique.map(p=>norm(p.task.name));
  const distinct=unique.filter((p,i)=>titles.indexOf(titles[i])===titles.lastIndexOf(titles[i]));
  for(const p of unique)if(meeting.receipts?.includes(p.task.id)){
    direct.push(p);
    used.add(p.task.id);
  }
  for(const {topic,quote} of meeting.followUps||[]){
    if(!safe(topic)||!safe(quote)||quote.length<8)continue;
    const ids=[...quote.matchAll(/\b(?:task\s*#\s*|teamwork\s*#\s*|teamwork task\s+)(\d+)\b/gi)].map(m=>m[1]);
    const exact=unique.filter(p=>ids.length?ids.includes(p.task.id):
      terms(p.task.name).size>=2&&includes(quote,p.task.name));
    if(exact.length===1){
      const p=exact[0];
      if(!used.has(p.task.id))direct.push(p);
      used.add(p.task.id);
      continue;
    }
    // Surrounding chatter ("after this call", "sent the email") can
    // accidentally match an unrelated campaign title. Rank the topic alone.
    const candidates=ids.length||exact.length?[]:distinct.filter(p=>!used.has(p.task.id))
      .map(p=>({p,score:overlap(p.task.name,topic)}))
      .filter(r=>r.score>=2).sort((a,b)=>b.score-a.score).slice(0,4).map(r=>r.p);
    options.push({topic,quote,candidates});
  }
  return {direct:direct.slice(0,3),options:options.sort((a,b)=>Number(!!b.candidates.length)-Number(!!a.candidates.length)).slice(0,14)};
}
const selection={type:'array',items:object({item:{type:'integer'},subject:{type:'string'},excerpt:{type:'string'},related:{type:'integer'}})};
const instructions=[
  'Follow-ups are possible topics from transcript excerpts, not proof of promises. Choose one or two concrete items to revisit, prioritizing those with relevant work marked complete since the call. Respect tentative language and corrections.',
  'For subject, use a short natural label like "Spring sale creative" or "Attribution test". Omit speech filler and awkward transcript phrasing. Include at least two key words from the specific task when related. No names, dates, statuses, pronouns or claims. For excerpt copy the supporting phrase verbatim from the topic or quote.',
  'For related, select a candidate number within that item only if clearly relevant to that subject. Prefer the same deliverable and channel. Use 0 when unsure. Never assume a related task fulfills the action. Only evidence refs belong in points. Never use a follow-up item number as a ref.',
  'Ask one concrete question about the outcome of a chosen follow-up. Ask whether it happened before assuming any change or test was made. Never attribute a request to the reader. Only the server reports current task status.'
].join(' ');
function choices(options){
  return options.map(({topic,quote,candidates},i)=>({item:i+1,topic,quote,
    candidates:candidates.map((p,j)=>({number:j+1,title:p.task.name,status:p.task.status}))}));
}
function picked(options,picks,safe){
  const rows=[],used=new Set();
  for(const {item,subject,excerpt=subject,related} of Array.isArray(picks)?picks:[]){
    const option=options[item-1];
    if(!option||used.has(item)||!Number.isInteger(item)||!safe(subject)||subject.length>90||/[|*\r\n]/.test(subject)||
      typeof excerpt!=='string'||excerpt.length<8||![option.topic,option.quote].some(s=>s.includes(excerpt))||
      !overlap(subject,excerpt)||overlap(subject,option.topic+' '+option.quote)!==terms(subject).size||subject.split(/\s+/).length>7||
      /\b(?:you|your|i|he|she|we|done|completed|blocked|finished|promised|agreed|approved)\b/i.test(subject))continue;
    used.add(item);
    const candidate=Number.isInteger(related)?option.candidates[related-1]:null;
    const page=candidate&&overlap(candidate.task.name,subject)>=2?candidate:null;
    rows.push({subject,page});
    if(rows.length===2)break;
  }
  return rows;
}
// Preserve useful, verifiable evidence even if the writer drops a topic or
// fails validation. A shared phrase is a search result, never proof that a
// commitment was fulfilled. Prefer a dated change over another open row.
function sharedPhrases(options){
  const related=[];
  for(const {quote,topic,candidates} of options)for(const page of candidates){
    const words=norm(page.task.name).split(' ');
    let subject='';
    for(let size=Math.min(5,words.length);size>=2&&!subject;size--){
      for(let start=0;start<=words.length-size;start++){
        const phrase=words.slice(start,start+size).join(' ');
        if(terms(phrase).size>=2&&includes(quote,phrase)&&includes(topic,phrase)){
          subject=phrase;
          break;
        }
      }
    }
    if(subject)related.push({subject,page});
  }
  return related.sort((a,b)=>Number(!!b.page.task.completedAt)-Number(!!a.page.task.completedAt)||
    b.subject.length-a.subject.length||String(b.page.task.completedAt||'').localeCompare(String(a.page.task.completedAt||'')));
}
module.exports={followThrough,selection,instructions,choices,picked,sharedPhrases};
