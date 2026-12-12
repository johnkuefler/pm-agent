'use strict';

const axios=require('axios');
const {keyFor}=require('../collaboration-store');
const {accountKey}=require('./agency-access');
const attendanceKey=bot=>keyFor('attendance',bot);
function zoomAccount(p) {
  const z=p?.extra_data?.zoom;
  return z && !z.guest && typeof z.conf_user_id==='string' && z.conf_user_id.length<=180 ? z.conf_user_id : null;
}
function agencyHistory({db,store,financial}) {
  async function attendees(id,signal) {
    const old=await store.read(attendanceKey(id));
    if(old?.verified && old.refreshAfter>Date.now())return old.accounts;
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
    await store.update(attendanceKey(id),()=>({id,verified:true,accounts:result,title:title?.slice(0,250)||null,refreshAfter:Date.now()+30*86400000}));
    return result;
  }
  async function allowed(id,users,signal) {
    if(!users?.length || !/^[a-zA-Z0-9_-]{1,100}$/.test(id))return false;
    const ids=await attendees(id,signal);
    const linked=await Promise.all(ids.map(zoom=>store.read(accountKey(zoom))));
    return users.every(user=>linked.some(row=>row?.user===user));
  }
  async function pages(meetings,users,signal) {
    const found=[];
    const linkedAccounts=new Map((await store.scan('zoomidentity')).map(r=>[r.key,r.value.user]));
    const verified=new Map((await store.scan('attendance')).filter(r=>r.value.verified).map(r=>[r.value.id,r.value.accounts]));
    const eligible=meetings.filter(m=>users.every(user=>verified.get(m.id)?.some(a=>linkedAccounts.get(accountKey(a))===user)));
    const pending=meetings.filter(m=>!verified.has(m.id)).slice(0,3);
    for(const m of [...eligible,...pending]) {
      if(found.length>=3)break;
      if(!await allowed(m.id,users,signal).catch(()=>false))continue;
      const row=await db.getState('meeting-assistance:'+m.id);
      const transcript=await db.getTranscript(m.id);
      if(row?.deleted || (row && row.bot_id!==m.id) || !transcript?.ended || !transcript.transcript?.length)continue;
      const title=row?.meta?.title || (await store.read(attendanceKey(m.id)))?.title || 'Meeting record';
      const notes=row?.notes?.status==='ready'?row.notes.result:null;
      // A risk mentioned on a call is historical evidence, not current task
      // state. Use a short verbatim excerpt only after attendee verification.
      const risk=notes?.risks?.find(r=>r?.quote && r.quote.length<=180 && !financial(r.quote)
        && !/[<>\n@]|https?:\/\//i.test(r.quote)
        && transcript.transcript[r.source_index]?.text?.includes(r.quote));
      const lines=notes ? [notes.summary,...(notes.decisions||[]).map(d=>d.text),...(notes.open_questions||[]).map(d=>d.text)] :
        transcript.transcript.slice(-30).map(t=>t.text);
      const text=lines.filter(s=>typeof s==='string'&&s.trim()&&!financial(s)).join('\n').slice(0,2100);
      if(text && !financial(title))found.push({type:'meeting',key:m.id,title,
        text,...(risk && {riskQuote:risk.quote}),at:Date.parse(transcript.ended),updated:transcript.ended,url:'https://'+process.env.RAILWAY_PUBLIC_DOMAIN+'/transcripts/'+m.id});
    }
    return found;
  }
  async function tick({signal}={}) {
    const all=(await db.listTranscripts()).filter(t=>t.ended && t.utterance_count>0);
    const known=new Map((await store.scan('attendance')).map(row=>[row.value.id,row.value]));
    const due=all.filter(t=>!(known.get(t.bot_id)?.refreshAfter>Date.now())).slice(0,24);
    for(let i=0;i<due.length;i+=4) {
      signal?.throwIfAborted();
      await Promise.all(due.slice(i,i+4).map(async t=>{
        try { await attendees(t.bot_id,signal); }
        catch { if(!signal?.aborted)await store.update(attendanceKey(t.bot_id),()=>({id:t.bot_id,verified:false,accounts:[],refreshAfter:Date.now()+3600000})); }
      }));
    }
  }
  async function linked(users) {
    if(!users.length)return false;
    const rows=await store.scan('zoomidentity');
    return users.every(user=>rows.some(r=>r.value.user===user));
  }
  return {attendees,allowed,pages,tick,linked};
}
module.exports={agencyHistory,zoomAccount};
