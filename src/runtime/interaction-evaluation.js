'use strict';

const { keyFor } = require('./collaboration-store');
const {voiceKeys,scopedKeys}=require('./reply-checks');
const {channelOutcome}=require('./brain/social/quality');
const hour = 3600000;
const historyKey = keyFor('quality','hours');
const audioKeys = ['onsetSamples','onsetFast','lookupSubmissions','lookupAudio',
  'conversationFast','lookupStarts','lookupFast','sharesSeen','sharesUnseen',
  'ordinaryTurns','ordinaryFast','invitedTurns','missedInvites','screenRequests','screenCues','screenConflicts',
  'visualRated','visualMismatch','screenExpired'];
const time = value => value == null ? NaN : new Date(value).getTime();
const bucket = at => Math.floor(at / hour);
const request = (channel,user,ts) => channel && user && ts ? JSON.stringify([channel,user,ts]) : null;
const count = value => Number.isSafeInteger(value) && value > 0 ? value : 0;

// Event times belong to the originating request or closed voice transport.
// Only counters cross the rolling report boundary.
function measure(rows, jobs, lookups, voice, at, spoken=[]) {
  const daily = {}, hours = {};
  const end = bucket(at);
  const capped = rows.length >= 250 || (jobs.length >= 100 && time(jobs.at(-1).created_at) >= at-24*hour);
  const start = Math.max(Math.ceil((at-24*hour)/hour),
    rows.length >= 250 ? bucket(time(rows.at(-1).received_at))+1 : 0,
    jobs.length >= 100 ? bucket(time(jobs.at(-1).created_at))+1 : 0);
  for (let i=start; i<end; i++) hours[i]={};
  function record(timestamp) {
    const bin = hours[bucket(timestamp)];
    return (key, n=1) => {
      if (!n) return;
      daily[key] = (daily[key] || 0) + n;
      if (bin) bin[key] = (bin[key] || 0) + n;
    };
  }
  const deferred = new Map();
  for (const job of jobs) {
    const o = job.origin;
    if (o?.kind !== 'slack') continue;
    const id = request(o.channel,o.requester,o.request_ts);
    if (!id) continue;
    if (!deferred.has(id)) deferred.set(id,[]);
    deferred.get(id).push(job);
  }
  const receipts = new Map();
  for (const r of rows) {
    if (r.response_kind === 'meeting_status') continue;
    const received = time(r.received_at);
    const add = record(received);
    if(channelOutcome(r,add))continue;
    if (r.metadata?.quality?.correction === true) add('corrections');
    if (['failed','error_message_delivered','unconfirmed'].includes(r.handling_status)) add('deliveryIssues');
    if (r.handling_status !== 'delivered' || r.response_kind === 'reaction') continue;
    add('replies');
    if (r.response_kind==='scoped_reply') {
      add('scopedReplies');
      for (const key of scopedKeys)
        if(r.metadata?.quality?.[key]===true)add(key);
    }
    const id = request(r.channel_id,r.user_id,r.inbound_ts);
    // A multi-part reply is valid. Flag a receipt attributed to two different asks.
    if (id && Array.isArray(r.response_slack_timestamps)) {
      for (const ts of new Set(r.response_slack_timestamps)) {
        if (!ts) continue;
        const key = JSON.stringify([r.channel_id,ts]);
        if (receipts.has(key) && receipts.get(key)!==id) add('receiptConflicts');
        receipts.set(key,id);
      }
    }
    const related = deferred.get(id);
    const elapsed = time(r.responded_at)-received;
    if (elapsed >= 0) {
      if(r.response_kind==='scoped_reply' && r.metadata?.quality?.guideReply===true){
        add('guideTimed');
        add('guideMs',elapsed);
      }
      add(related ? 'acks' : 'timed');
      if (elapsed < (related ? 2000 : 3000)) add(related ? 'fastAcks' : 'fast');
    }
    for (const job of related || []) {
      if (job.connection_id !== 'native-nora-brief' || job.label !== 'meeting prep') continue;
      const ms = time(job.delivery?.at)-received;
      if (job.status === 'done' && job.delivery?.state === 'delivered' && ms >= 0) {
        add('preps');
        if (ms < 10000) add('fastPreps');
      }
    }
    const a = r.metadata?.assessment;
    if (!a) continue;
    add('reviewed');
    if (['yes','no'].includes(a.advanced))add('followupsRated');
    if (a.advanced==='no')add('noProgress');
    if (['yes','no'].includes(a.reducedWork))add('effortRated');
    if (a.reducedWork==='yes')add('reducedWork');
    if (a.completed === 'no') add('incomplete');
    if (a.accurate === 'no') add('inaccurate');
    if (a.respectedPermissions === 'no') add('permissionConcerns');
    if (a.groundedReaction === 'no') add('embellishment');
    if (a.continuity === 'no') add('continuityLoss');
    if (a.warmth === 'no') add('warmthMiss');
    if (a.warmth === 'no' || a.appropriateTone === 'no' || a.respectedEnding === 'no' || a.unwantedOffer === 'yes') add('socialConcerns');
  }
  for (const sample of spoken) {
    const add=record(sample.at);
    for (const key of sample.counts) add(key);
  }
  for (const v of voice) {
    const add = record(v.at ?? v.expires-24*hour);
    if (Number.isSafeInteger(v.onsetSamples)) add('trackedTurns',count(v.turns));
    // Older sessions recorded only the two-second target.
    if (Number.isSafeInteger(v.conversationFast)) add('conversationStarts',count(v.ordinaryTurns));
    for (const k of ['turns','quietTurns','yields',...audioKeys,...voiceKeys]) add(k,count(v[k]));
  }
  for (const l of lookups) {
    const add = record(l.started);
    add('lookups');
    if (l.status === 'unavailable') add('unavailable');
    if (l.status !== 'submitted') continue;
    add('submitted');
    if (Array.isArray(l.sources) && l.sources.length) add('withSources');
    const ms = time(l.submittedAt)-time(l.started);
    if (ms >= 0) {
      add('timedLookups');
      add('lookupMs',ms);
    }
  }
  return {daily,hours,end,capped};
}

// Replace closed hours while their underlying receipts can still change.
// Never sum overlapping 24-hour snapshots or backfill a truncated hour.
async function evaluate(store, rows, jobs, lookups, voice, at, spoken=[]) {
  const {daily,hours,end,capped} = measure(rows,jobs,lookups,voice,at,spoken);
  const {value} = await store.update(historyKey, prev => {
    if (prev?.at > at) return null;
    const bins = {...prev?.bins,...hours};
    for (const i of Object.keys(bins)) if (i < end-336 || i >= end) delete bins[i];
    return {at,bins,expires:at+15*24*hour};
  });
  function week(until) {
    const totals = {hours:0};
    for (let i=until-168; i<until; i++) {
      const bin = value.bins[i];
      if (!bin) continue;
      totals.hours++;
      for (const [k,n] of Object.entries(bin)) totals[k]=(totals[k] || 0)+n;
    }
    return totals;
  }
  return {daily,capped,through:end*hour,current:week(end),previous:week(end-168)};
}

module.exports = {evaluate, audioKeys, historyKey};
