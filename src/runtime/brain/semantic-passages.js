'use strict';

const {createHash}=require('node:crypto');
const {keyFor}=require('../collaboration-store');

// A whole-site directory must never answer queries for a space or a single page.
// Use distinct bindings even when the underlying document happens to be identical.
function identity(r) {
  const parts={
    confluence:[r.transport,r.cloudId,r.entireSite===true,r.spaceId,r.pageId],
    wiki:[r.transport,r.vault],
    teamwork:[String(r.projectId)],
    fleet:[r.agentSlug,r.clientName],
    meeting:[r.botId],
    github:[r.ownerId,r.repoId],
  }[r.type];
  if(parts)return keyFor('semantic',[r.type,...parts]);
}
const hash=(...items)=>createHash('sha256').update(JSON.stringify(items)).digest('hex');
const fingerprint=page=>hash(page.title,page.content);

// Split on natural boundaries while retaining original offsets for a fresh
// read. An unusually long line still gets windows with a small overlap.
function passages(text,title,financial) {
  const out=[];
  if(!text || financial(title))return out;
  let start=0;
  const front=text.match(/^\uFEFF?---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/);
  if(front)start=front[0].length;
  let heading='';
  const seen=new Set();
  while(start<text.length && out.length<512) {
    const part=text.slice(start,start+650);
    const h=part.match(/^#{1,6}\s+([^\n]+)/);
    if(h){heading=h[1].slice(0,80);seen.clear();}
    const next=part.search(/\n(?=#{1,6}\s)/);
    let end=start+part.length;
    if(next>=0)end=start+next+1;
    else if(end<text.length){
      const cut=Math.max(part.lastIndexOf('\n')+1,part.lastIndexOf('. ')+2);
      if(cut>300)end=start+cut;
      else if(part.lastIndexOf(' ')>300)end=start+part.lastIndexOf(' ')+1;
    }
    // Repeated template lines in a long page can bury its only answer.
    // Collapse duplicate sentences for the encoder only, never for evidence.
    const lines=new Set(text.slice(start,end).trim().split(/(?<=[.!?])\s+|\n+/));
    const body=[...lines].filter(s=>!seen.has(s)).join(' ');
    for(const line of lines)if(line.length>32)seen.add(line);
    const input=[title.slice(0,100),!h&&heading,body].filter(Boolean).join('\n');
    if(body && !financial(input))out.push({start,end,input});
    start=end<text.length && next<0 && !/[.!?]\s$|\n$/.test(text.slice(start,end)) ? end-72 : end;
  }
  return out;
}

// A match points into a specific rendition. Never apply offsets to a different
// version or turn stored vector data into evidence on its own.
function passageRead(page,hit) {
  if(!hit || !Number.isInteger(hit.start) || !Number.isInteger(hit.end) || !hit.version?.endsWith(':'+fingerprint(page)) ||
     hit.start<0 || hit.end>page.content.length || hit.start>=hit.end)return null;
  // Fleet is already bounded to five runs. Always keep the chronology
  // even if the closest match was an older run.
  if(page.source==='fleet')return page;
  let lo=Math.max(0,hit.start-700), hi=Math.min(page.content.length,hit.end+900);
  if(page.source==='teamwork'){
    // Keep owners, dates and statuses attached to their original records.
    lo=page.content.lastIndexOf('\n',lo-1)+1;
    const next=page.content.indexOf('\n',hi);
    hi=next<0?page.content.length:next;
  }
  let content=page.content.slice(lo,hi);
  if(page.source==='confluence'||page.source==='wiki') {
    // Repeated footers can dominate a short excerpt. Keep the source text
    // verbatim and omit only identical complete sentences.
    content=[...new Set(content.split(/(?<=[.!?]) +/))].join(' ');
  }
  return {...page,content,partial:page.partial || lo>0 || hi<page.content.length};
}
module.exports={identity,hash,fingerprint,passages,passageRead};
