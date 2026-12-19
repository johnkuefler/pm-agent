'use strict';

const { keyFor } = require('./collaboration-store');
const { digest } = require('../surfaces/meeting/assistance-context');
const { playbackRow } = require('../surfaces/meeting/recall-events');
const reviewSource = row => row?.source === 'recall' || playbackRow(row);
const day = 86400000;
// Cursor positions from arrival-ordered reviews cannot be reused for spoken order.
const key = id => keyFor('zoomreview',[2,id]);

function* spokenOrder(rows) {
  let batch = [];
  const byTime = (a,b) => a[1].start_seconds - b[1].start_seconds;
  for (const [index,row] of rows.entries()) {
    // Only sort on the same recording clock. Untimed or edited rows remain barriers.
    const timed = reviewSource(row) && row.recording_id && Number.isFinite(row.start_seconds);
    if (batch.length && (!timed || row.recording_id!==batch[0][1].recording_id)) {
      yield* batch.sort(byTime);
      batch = [];
    }
    if (timed) batch.push([index,row]);
    else yield [index,row || {}];
  }
  yield* batch.sort(byTime);
}

// Recall may split either speaker across several final events. Keep a spoken
// progress update with the resulting answer, and never bridge a removed turn.
function exchanges(rows, safe) {
  const turns = [], pairs = [];
  for (const [index,row] of spokenOrder(rows)) {
    const {participant_id:id, recording_id:recording, start_seconds:at, voice_window:window} = row;
    const bot = row.is_assistant === true;
    const last = turns.at(-1);
    if (!reviewSource(row) || !recording || !Number.isFinite(at) || id == null ||
        window === null || !row.text || (!bot && row.is_bot) || bot !== (String(id) === '2147483647')) {
      turns.push({blocked:true,at,recording});
      continue;
    }
    const end = Number.isFinite(row.end_seconds) ? Math.max(at,row.end_seconds) : at;
    if (last && last.id === id && last.recording === recording && last.window === window &&
        at-last.end <= (bot ? 90 : 12)) {
      last.text += ' '+row.text;
      last.end = Math.max(last.end,end);
      last.timed=last.timed && Number.isFinite(row.end_seconds) && row.end_seconds>=at;
    } else turns.push({index,id,recording,window,at,end,text:row.text,bot,
      timed:Number.isFinite(row.end_seconds) && row.end_seconds>=at});
  }
  // A long human turn can overlap several shorter turns before Nora replies.
  let humanEnd = -Infinity;
  for (let i=1;i<turns.length;i++) {
    const a=turns[i], q=turns[i-1], before=turns[i-2], next=turns[i+1];
    if (before?.recording!==q.recording) humanEnd = -Infinity;
    else if (before?.bot===false) humanEnd = Math.max(humanEnd,before.end);
    if (!a.bot || q.bot || q.blocked || q.recording!==a.recording || q.window!==a.window ||
        humanEnd>q.at || (before?.bot===false && before.recording===q.recording && before.at===q.at) ||
        (next && next.recording===a.recording && next.at<a.end) ||
        a.at===q.at || a.at<q.end || a.at-q.end>90 || !safe(q.text) || !safe(a.text)) continue;
    const prior=pairs.at(-1);
    const previous=prior && prior.i===i-2 && turns[i-3].id===q.id && turns[i-3].recording===q.recording &&
      turns[i-3].window===q.window && q.at>=turns[i-2].end && q.at-turns[i-2].end<90 &&
      prior.question.length<=600 && prior.answer.length<=600 ?
      {question:prior.question,answer:prior.answer} : undefined;
    const earlier=previous && prior.previous ? [...(prior.earlier||[]),prior.previous].slice(-3) : undefined;
    pairs.push({i,index:a.index,question:q.text,answer:a.text,previous,...(earlier && {earlier}),
      ...(q.timed && {gapMs:Math.round((a.at-q.end)*1000)})});
  }
  return pairs;
}

// Only fixed counts and row positions may survive the review. Never store
// provider explanations, snippets, names, or judgments about participants.
function score(r, prior) {
  const flags=[];
  if (r.completed==='no') flags.push('zoomMissed');
  if (r.accurate==='no') flags.push('zoomContradiction');
  if (r.followThrough==='stopped_short') flags.push('zoomStoppedShort');
  if (r.followThrough==='promise_only') flags.push('zoomPromiseOnly');
  if (prior && r.advanced==='no') flags.push('zoomNoProgress');
  if (r.groundedReaction==='no') flags.push('zoomEmbellishment');
  if (prior && r.continuity==='no') flags.push('zoomContinuityLoss');
  if (r.warmth==='no' || r.appropriateTone==='no' || r.unwantedOffer==='yes') flags.push('zoomTone');
  return {flags, counts:['zoomReviewed',...flags,
    ...(['yes','no'].includes(r.completed) ? ['zoomCompletionRated'] : []),
    ...(prior && ['yes','no'].includes(r.advanced) ? ['zoomFollowupsRated'] : [])]};
}

function zoomReview({db,store,safe,review,now}) {
  async function annotate(doc) {
    if (!doc?.ended || !doc.transcript?.some(t=>t.is_assistant)) return doc;
    if (doc.transcript.some(playbackRow)) {
      doc = { ...doc, spokenOrder: Array.from(spokenOrder(doc.transcript), ([index])=>index) };
    }
    if (!store.read) return doc;
    const state=await store.read(key(doc.bot_id)).catch(()=>null);
    if (!state || state.expires<=now() || state.hash!==digest(doc.transcript)) return doc;
    return {...doc, replyReviews:state.results.map(({index,flags,gapMs})=>({index,flags,
      ...(Number.isFinite(gapMs) && {gapMs})}))};
  }

  async function run(at,signal,tests=[]) {
    const report={calls:0,waitingCalls:0,processed:0,status:'idle',samples:[]};
    if (!db.recentVoiceCalls) return report;
    try {
      const calls=await db.recentVoiceCalls(at,tests);
      report.capped=calls.length>50;
      const saved=new Map((await store.scan('zoomreview')).map(r=>[r.key,r.value]));
      // Reserve at most four judgments per pass, even across a backlog of calls.
      let budget=process.env.ANTHROPIC_API_KEY ? 4 : 0;
      if (!budget) report.status='disabled';
      let reads=0;
      for (const call of calls.slice(0,50).reverse()) {
        const k=key(call.bot_id), revision=call.revision, ended=Date.parse(call.ended);
        let state=saved.get(k);
        if (state?.revision!==revision) state=null;
        report.calls++;
        if (!state?.done && budget && !signal.aborted && reads++<6) {
          const doc=await db.getTranscript(call.bot_id);
          if (!doc?.ended) continue;
          const pairs=exchanges(doc.transcript,safe);
          const hash=digest(doc.transcript);
          const lease=now()+60000;
          const claim=await store.update(k,old=>{
            if (old?.lease>now() || old?.at>=at || (old?.revision===revision && old.done)) return null;
            // Resume the latest committed cursor, which can advance after the scan.
            return {at,hash,revision,results:old?.hash===hash ? old.results : [],lease,expires:ended+day};
          });
          state=claim.value;
          if (claim.changed) {
            const results=[...state.results];
            for (const p of pairs.slice(results.length)) {
              if (!budget || signal.aborted) break;
              budget--;
              try {
                const r=await review({surface:'zoom',question:p.question,answer:p.answer,previous:p.previous,...(p.earlier && {earlier:p.earlier})},signal);
                if (signal.aborted) break;
                const result=score(r,p.previous);
                if(Number.isFinite(p.gapMs)){
                  result.gapMs=p.gapMs;
                  result.counts.push('zoomTimed');
                  if(p.gapMs>=3000)result.counts.push('zoomLongGap');
                }
                results.push({index:p.index,...result});
                report.processed++;
                report.status='reviewed';
              } catch { report.status='unavailable'; budget=0; break; }
            }
            state=(await store.update(k,old=>old?.at===at && old.revision===revision ?
              {...old,lease:0,results,done:results.length===pairs.length} : null)).value;
          }
        }
        if (!state?.done) report.waitingCalls++;
        if (state?.revision===revision) for (const result of state.results)
          report.samples.push({at:ended,counts:result.counts});
      }
    } catch { report.status='unavailable'; }
    return report;
  }
  async function examples(at,tests=[]) {
    const calls=await db.recentVoiceCalls(at,tests);
    const saved=new Map((await store.scan('zoomreview')).map(r=>[r.key,r.value]));
    const out=[];
    for(const call of calls.slice(0,50)){
      const state=saved.get(key(call.bot_id));
      if(state?.revision!==call.revision || state.expires<=at || !state.results.some(r=>r.flags.length)) continue;
      const doc=await db.getTranscript(call.bot_id);
      if(!doc?.ended || state.hash!==digest(doc.transcript)) continue;
      for(const p of exchanges(doc.transcript,safe)){
        const flags=state.results.find(r=>r.index===p.index)?.flags;
        if(flags?.length)out.push({ref:keyFor('lesson',[call.bot_id,p.index]),surface:'Zoom',flags,question:p.question,answer:p.answer,previous:p.previous});
        if(out.length===3)return out;
      }
    }
    return out;
  }
  return {run,annotate,examples};
}

module.exports={zoomReview,exchanges};
