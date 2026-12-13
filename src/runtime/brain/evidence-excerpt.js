'use strict';

// Rank actual passages only. Never promote a generated summary or a search snippet to evidence.
function excerpt(page, question) {
  if (page.source === 'fleet' || page.content.length <= 2400) return page;
  let lines = page.content.split(/\n+|(?<=[.!?])\s+/);
  if (page.source === 'teamwork') {
    try {
      const data=JSON.parse(page.content);
      lines=[JSON.stringify({project:data.project,status:data.status,end:data.end}),
        ...(data.milestones || []).map(m=>'Milestone '+JSON.stringify(m)),...(data.tasks || []).map(t=>'Task '+JSON.stringify(t))];
    } catch { /* Large provider pages are already bounded and may contain partial JSON. */ }
  }
  const terms=require('./internal-context').questionTerms(question).filter(w=>w.length>=3);
  const words=new Set(terms.length ? terms : question.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) || []);
  const scored=lines.flatMap(line=>line.match(/[\s\S]{1,750}/g) || []).map((line,i)=>({line,i,
    score:[...words].filter(w=>line.toLowerCase().includes(w)).length}));
  const selected=[];
  let bytes=0;
  for(const entry of scored.sort((a,b)=>b.score-a.score || a.i-b.i)) {
    if(bytes+entry.line.length>2350) continue;
    selected.push(entry); bytes+=entry.line.length+1;
  }
  return {...page,partial:true,content:selected.sort((a,b)=>a.i-b.i).map(v=>v.line).join('\n')};
}

// For a single documentation topic prefer the full phrase over a heading
// containing only one shared term. Preserve other sources and comparisons.
function focusDocuments(pages,question) {
  if(pages.length<2 || pages.some(p=>p.source!=='confluence'))return pages;
  const words=require('./internal-context').questionTerms(question);
  if(words.length<2 || words.length>6)return pages;
  const phrase=new RegExp('\\b'+words.map(w=>w+'s?').join('[\\s-]+')+'\\b','i');
  const exact=pages.filter(p=>phrase.test(p.title)||phrase.test(p.content));
  return exact.length ? exact : pages;
}
module.exports={excerpt,focusDocuments};
