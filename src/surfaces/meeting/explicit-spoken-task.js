'use strict';

// One-command creation is reserved for one complete instruction from the same speaker.
// Conversational, incomplete or competing descriptions go through the private draft instead.
function isoDate(value,today) {
  const anchor=Date.parse(today+'T12:00:00Z');
  if (!Number.isFinite(anchor)) return null;
  if (/^(?:today|tomorrow)$/i.test(value)) return new Date(anchor+(/^tomorrow$/i.test(value)?86400000:0)).toISOString().slice(0,10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  if (!/^(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?) \d{1,2}(?:st|nd|rd|th)? \d{4}$/i.test(value))return null;
  const stamp=Date.parse(value.replace(/(\d)(st|nd|rd|th)\b/i,'$1')+' 12:00 UTC');
  return Number.isFinite(stamp) && new Date(stamp).getUTCDate()===Number(value.match(/\d+/)[0])?new Date(stamp).toISOString().slice(0,10):null;
}
function explicitSpokenTask(text,today) {
  const normalized=String(text||'').trim().replace(/[.;,]\s*/g,' ').replace(/\s+/g,' ').replace(/[!?]+$/,'').trim();
  const match=normalized.match(/^(?:the )?task (?:title )?is (.{3,150}?) (?:for |in )?(?:the )?project (?:is )?(.{1,120}?) (?:the )?(?:task )?list (?:is )?(.{1,100}?) assign(?:ed)? (?:it |this )?to me start(?:s|ing)? (?:on )?(.{4,30}?) due (?:on )?(.{4,30}?) estimate(?:d)? (?:is )?(\d{1,5}) minutes?$/i);
  if(!match || /\b(?:maybe|unless|instead|not|don't|might|either|or|cancel|example|hypothetically)\b/i.test(normalized))return null;
  const [,name,project,list,start_date,due_date,minutes]=match;
  return {name,project,list,assignee:'me',start_date:isoDate(start_date,today),due_date:isoDate(due_date,today),estimate_minutes:Number(minutes)};
}
module.exports={explicitSpokenTask};
