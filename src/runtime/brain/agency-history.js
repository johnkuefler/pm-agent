'use strict';

const axios=require('axios');
const {keyFor}=require('../collaboration-store');
const {accountKey}=require('./agency-access');
const {digest}=require('../../surfaces/meeting/assistance-context');
const localDay=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Chicago',year:'numeric',month:'2-digit',day:'2-digit'});
const localTime=new Intl.DateTimeFormat('en-US',{timeZone:'America/Chicago',hour:'numeric',minute:'2-digit',second:'2-digit'});
const attendanceKey=bot=>keyFor('attendance',bot);
function zoomAccount(p) {
  const z=p?.extra_data?.zoom;
  return z && z.guest===false && !p.is_bot && typeof z.conf_user_id==='string' && z.conf_user_id.length>0 && z.conf_user_id.length<=180 ? z.conf_user_id : null;
}
// Indexing and retrieval must agree on offsets. Nora's own replies are
// not independent evidence, even if they sound like the question.
const human=t=>t && !t.is_assistant && !t.is_bot && String(t.participant_id)!=='2147483647' &&
  typeof t.text==='string' && t.text.trim();
function meetingText(transcript,financial) {
  return transcript.filter(human)
    .map(t=>(t.speaker ? String(t.speaker).slice(0,100)+': ' : '')+t.text.trim())
    .filter(line=>!financial(line)).join('\n');
}
// Offsets address one version of both sources. Keep speech first so a
// screen-only edit cannot silently turn an old hit into a new observation.
function meetingEvidence(transcript,row,financial) {
  const speech=meetingText(transcript,financial);
  const revision=digest(transcript);
  if(!Array.isArray(row?.screen_notes)||!row.screen_notes.length)return {content:speech,revision,spokenRevision:revision};
  const observations=[],labels=[];
  for(const item of row.screen_notes.slice(0,240)){
    const text=item?.text;
    if(typeof text!=='string'||!text.trim()||text.length>500||financial(text)||
       /https?:\/\/|@|[a-f0-9]{16,}/i.test(text)||!Number.isFinite(Date.parse(item.timestamp)))continue;
    const line=text.replace(/\s+/g,' ').trim();
    labels.push(line);
    observations.push(localTime.format(new Date(item.timestamp))+' Central: '+line);
  }
  const screen=observations.join('\n');
  return {revision:'visual:ct:'+digest([revision,screen]),content:screen?speech+'\n## Shared screen\n'+screen:speech,
    spokenRevision:revision,screenStart:speech.length+1,recent:observations.slice(-2).join('\n'),
    observations:labels};
}
function agencyHistory({db,store,financial,directory,semantic}) {
  async function attendees(id,signal) {
    const old=await store.read(attendanceKey(id));
    if(old?.verified && (!directory||old.signedInOnly) && old.refreshAfter>Date.now())return old.accounts;
    const {data:bot}=await axios.get('https://'+process.env.RECALL_REGION+'.recall.ai/api/v1/bot/'+encodeURIComponent(id)+'/',{
      headers:{Authorization:'Token '+process.env.RECALL_API_KEY},timeout:4500,signal});
    if(bot.id!==id || !bot.status_changes?.some(s=>s.code==='done')) {
      await store.update(attendanceKey(id),()=>({id,verified:false,accounts:[],refreshAfter:Date.now()+3600000}));
      return [];
    }
    const accounts=new Set();
    for(const rec of bot.recordings||[]) {
      const url=rec.media_shortcuts?.participant_events?.data?.participants_download_url;
      if(!url || new URL(url).protocol!=='https:')continue;
      const {data}=await axios.get(url,{timeout:4500,signal,maxRedirects:0,maxContentLength:6*1024*1024});
      if(!Array.isArray(data))continue;
      for(const p of data){const account=zoomAccount(p);if(account)accounts.add(account);}
    }
    const result=[...accounts];
    const title=bot.recordings?.map(r=>r.media_shortcuts?.meeting_metadata?.data?.title).find(t=>typeof t==='string' && !financial(t));
    await store.update(attendanceKey(id),()=>({id,verified:true,signedInOnly:true,accounts:result,title:title?.slice(0,250)||null,refreshAfter:Date.now()+30*86400000}));
    return result;
  }
  async function allowed(id,users,signal,revision,workspace=false) {
    if((!workspace && !users?.length) || !/^[a-zA-Z0-9_-]{1,100}$/.test(id))return false;
    signal?.throwIfAborted();
    const ids=workspace ? [] : await attendees(id,signal);
    if(directory || workspace){
      const row=await db.getState('meeting-assistance:'+id);
      if(row?.deleted || (row && row.bot_id!==id))return false;
      if(!workspace){
        const links=await directory.resolve(users);
        if(!users.every(u=>ids.some(id=>links.get(accountKey(id))?.user===u)))return false;
      }
      // A queued receipt can outlive a deleted transcript or a cached roster.
      const transcript=await db.getTranscript(id);
      return Boolean(transcript?.ended&&transcript.transcript?.length&&(!transcript.bot_id||transcript.bot_id===id)&&
        (!revision||revision===(revision.startsWith('visual:')?
          meetingEvidence(transcript.transcript,row,financial).revision:digest(transcript.transcript))));
    }
    const linked=await Promise.all(ids.map(zoom=>store.read(accountKey(zoom))));
    return users.every(user=>linked.some(row=>row?.user===user));
  }
  async function pages(meetings,users,signal,limit=3,{prep=false,question,callDate,workspace=false,priorUrls=[],timing,readback}={}) {
    const found=[];
    if(!workspace && !users?.length)return [];
    signal?.throwIfAborted();
    const resolve=async()=>directory ? await directory.resolve(users) : new Map((await store.scan('zoomidentity')).map(r=>[r.key,r.value]));
    let linkedAccounts=workspace ? null : await resolve();
    if(!workspace && !linkedAccounts.size)return [];
    const verified=workspace ? null : new Map((await store.scan('attendance')).filter(r=>r.value.verified).map(r=>[r.value.id,r.value]));
    // Constrain the search before ranking. A similar conversation from a
    // different month used to crowd out the requested day's actual transcript.
    const day=/^\d{4}-\d{2}-\d{2}$/.test(callDate)?callDate:null;
    if(day)meetings=meetings.filter(m=>Number.isFinite(Date.parse(m.date))&&localDay.format(new Date(m.date))===day);
    const eligible=workspace ? meetings.slice() : meetings.filter(m=>users.every(user=>verified.get(m.id)?.accounts?.some(a=>linkedAccounts.get(accountKey(a))?.user===user)));
    const pending=workspace ? [] : meetings.filter(m=>!verified.has(m.id)).slice(0,3);
    if(callDate==='latest'){
      eligible.splice(1);
      // A just-ended meeting may not have reached the attendance scan yet.
      // Only try newer candidates, with the same signed-in checks below.
      const newest=eligible[0];
      if(newest)pending.splice(pending.filter(m=>Date.parse(m.date)>Date.parse(newest.date)).length);
    }
    // Score eligible calls before applying the excerpt limit.
    // Keep a slot for the most recent call, which may correct an older decision.
    const ranked=[];
    // Repeated questions can outrank the original answer. Let the same
    // synthesis compare more distinct meetings without a second model call.
    const expanded=workspace && question && !prep && callDate!=='latest';
    const breadth=expanded ? 8 : 2;
    if(question && semantic && !prep && !financial(question)) {
      signal?.throwIfAborted();
      const ids=new Set(eligible.filter(m=>{
        if(workspace)return true;
        const attendance=verified.get(m.id);
        return attendance.signedInOnly===true && attendance.refreshAfter>Date.now();
      }).map(m=>m.id));
      if(ids.size) {
        const start=Date.now();
        try {
          const matches=await semantic.meetings([...ids],question,signal,breadth+1);
          for(const hit of matches) {
            if(ids.delete(hit.id))ranked.push({id:hit.id,hit});
            if(ranked.length===breadth)break;
          }
        } catch { /* Keep the chronological lookup when search is down. */ }
        finally {if(timing)timing.searchMs=Date.now()-start;}
        signal?.throwIfAborted();
        // A directory link may have changed while waiting for the query.
        if(!workspace){
          linkedAccounts=await resolve();
          if(!linkedAccounts.size)return [];
        }
      }
    }
    const prior=expanded && priorUrls.length ? eligible.filter(m=>priorUrls.includes('https://'+process.env.RAILWAY_PUBLIC_DOMAIN+'/transcripts/'+m.id))
      .slice(0,3).map(m=>ranked.find(r=>r.id===m.id)||m) : [];
    const candidates=callDate==='latest' ? [...pending,...ranked,...eligible] : [...prior,...ranked,...eligible,...pending];
    const cap=expanded ? Math.min(limit,Math.max(3,ranked.length+1),9) : Math.min(limit,3);
    for(const m of candidates) {
      if(callDate==='latest' && found.length)break;
      if(found.some(p=>p.key===m.id))continue;
      if(found.length>=cap)break;
      signal?.throwIfAborted();
      if(!workspace){
        const ids=await attendees(m.id,signal).catch(()=>[]);
        if(!users.every(user=>ids.some(id=>linkedAccounts.get(accountKey(id))?.user===user)))continue;
      }
      const row=await db.getState('meeting-assistance:'+m.id);
      if(row?.deleted || (row && row.bot_id!==m.id))continue;
      const transcript=await db.getTranscript(m.id);
      if((transcript?.bot_id&&transcript.bot_id!==m.id)||!transcript?.ended || !transcript.transcript?.length)continue;
      if(day && localDay.format(new Date(transcript.ended))!==day)continue;
      const title=row?.meta?.title || (await store.read(attendanceKey(m.id)))?.title || 'Meeting record';
      const evidence=question&&!prep?meetingEvidence(transcript.transcript,row,financial):null;
      const spokenRevision=evidence?.spokenRevision || (prep?digest(transcript.transcript):null);
      const revision=evidence?.revision||spokenRevision;
      let excerpt;
      if(m.hit) {
        const {version,start,end}=m.hit;
        if(version!==revision || !Number.isInteger(start) || !Number.isInteger(end) || start<0 || end<=start)continue;
        const body=evidence.content;
        if(end>body.length)continue;
        excerpt=body.slice(start,end).trim();
        if(!excerpt || financial(excerpt))continue;
      }
      // A recent screen can answer a question before the next index pass.
      // Never add it to general briefs, preparation or task extraction.
      const visual=m.hit?.start>=evidence?.screenStart;
      if(visual)excerpt='Shared screen observation: '+excerpt.replace(/^## Shared screen\s*/,'');
      const recent=!visual && evidence?.recent ? 'Shared screen observations: '+evidence.recent : '';
      const current=!spokenRevision||!row?.notes?.transcript_hash||spokenRevision===row.notes.transcript_hash;
      const notes=current&&row?.notes?.status==='ready'?row.notes.result:null;
      // Reconciliation may time out after every segment was saved. Use the
      // original words as discussion evidence only, never as authorization.
      const drafts=prep&&row?.notes?.transcript_hash===revision&&row.notes.cursor>0&&
        row.notes.cursor===row.notes.total_segments?row.notes.result:null;
      const followUps=prep?((notes||drafts)?.todos||[]).filter(d=>d?.text&&d.quote?.trim()&&
        transcript.transcript[d.source_index]?.text?.includes(d.quote)&&!financial(d.quote)&&!financial(d.text))
        .slice(0,32).map(d=>({topic:d.text.slice(0,180),quote:d.quote.slice(0,400)})):[];
      const receipts=prep&&users.length===1?(await store.scan('spokendraft')).filter(({value:r})=>
        r.bot===m.id&&r.state==='verified'&&r.user===users[0]&&/^\d+$/.test(r.taskId))
        .map(({value:r})=>String(r.taskId)):[];
      // A risk mentioned on a call is historical evidence, not current task
      // state. Use a short verbatim excerpt only after attendee verification.
      const risk=notes?.risks?.find(r=>r?.quote && r.quote.length<=180 && !financial(r.quote)
        && !/[<>\n@]|https?:\/\//i.test(r.quote)
        && transcript.transcript[r.source_index]?.text?.includes(r.quote));
      // A narrative summary can consume every character before the first
      // decision. Reserve room for follow-ups backed by the original call.
      const topics=(key,label)=>(notes?.[key]||[]).filter(d=>d?.text && d.quote?.trim() &&
        transcript.transcript[d.source_index]?.text?.includes(d.quote) && !financial(d.quote) && !financial(d.text))
        .slice(0,2).map(d=>label+': '+d.text.slice(0,165));
      const discussion=transcript.transcript.filter(human);
      const lines=prep && notes ? [...topics('decisions','Decision'),...topics('open_questions','Question'),
        ...topics('risks','Risk'),...topics('todos','Follow-up'),notes.summary] :
        drafts&&followUps.length ? [...followUps.slice(-5).map(f=>f.quote),...discussion.slice(-15).map(t=>t.text)] :
        evidence ? (excerpt && !(workspace && visual) ? [] : [meetingText(discussion.slice(-18),financial)]) :
        notes ? [notes.summary,...(notes.decisions||[]).map(d=>d.text),...(notes.open_questions||[]).map(d=>d.text)] :
        excerpt ? [] : discussion.slice(-30).map(t=>t.text);
      // When the whole record fits, keep the same evidence whichever chunk
      // matched. A short follow-up may need both speech and the slide.
      const complete=workspace && evidence?.content.length<=1450 && evidence.content
        .replace('\n## Shared screen\n','\nShared screen observations: ').trim();
      const text=complete || [excerpt,recent,...lines].filter(s=>typeof s==='string'&&s.trim()&&!financial(s)).join('\n').slice(0,2100);
      if(text && !financial(text) && !financial(title))found.push({type:'meeting',key:m.id,title,
        // Only the directory-backed path requires signed-in attendance.
        // Never forward a roster, identity or other attendee information.
        ...(directory && !workspace && {attendanceVerified:true}),
        ...(evidence && {meetingDay:localDay.format(new Date(transcript.ended))}),
        ...(readback && workspace && evidence?.observations && {observations:evidence.observations}),
        ...(revision&&{revision}),...(prep&&{followUps,receipts}),
        text,...(risk && {riskQuote:risk.quote}),at:Date.parse(transcript.ended),updated:transcript.ended,url:'https://'+process.env.RAILWAY_PUBLIC_DOMAIN+'/transcripts/'+m.id});
    }
    return found;
  }
  async function tick({signal}={}) {
    const all=(await db.listTranscripts()).filter(t=>t.ended && t.utterance_count>0);
    const known=new Map((await store.scan('attendance')).map(row=>[row.value.id,row.value]));
    const due=all.filter(t=>{
      const row=known.get(t.bot_id);
      return !(row?.refreshAfter>Date.now())||directory&&row.verified&&!row.signedInOnly;
    }).slice(0,24);
    for(let i=0;i<due.length;i+=4) {
      signal?.throwIfAborted();
      await Promise.all(due.slice(i,i+4).map(async t=>{
        try { await attendees(t.bot_id,signal); }
        catch { if(!signal?.aborted)await store.update(attendanceKey(t.bot_id),old=>({...old,id:t.bot_id,verified:false,accounts:[],refreshAfter:Date.now()+3600000})); }
      }));
    }
  }
  async function linked(users) {
    if(!users.length)return false;
    if(directory){
      const links=await directory.resolve(users);
      return users.every(user=>[...links.values()].some(l=>l.user===user));
    }
    const rows=await store.scan('zoomidentity');
    return users.every(user=>rows.some(r=>r.value.user===user));
  }
  return {attendees,allowed,pages,tick,linked};
}
module.exports={agencyHistory,zoomAccount,meetingText,meetingEvidence};
