'use strict';

const MAX_ISSUES = 4;
const {judge,events,valid}=require('./affect/judgment');

function conversationalVoice(level) {
  if (!level) return '';
  const energy = level <= 3 ? 'Use a gentle lift on the key word and an attentive rhythm.'
    : level <= 6 ? 'Sound upbeat from the first words: a smile in the voice, a lively rhythm, and a little lift on the key word.'
    : 'Sound bright and animated from the first words, with playful pitch changes and crisp, buoyant phrasing.';
  return energy + ' Use this delivery for greetings, banter and everyday answers. Let the sound carry the energy. For difficult news or a correction, soften the smile and settle into a steady pace.';
}

// The native audio model receives all branches before the first input packet. It can
// select one from speech immediately, including when the transcript arrives after audio.
const openingDelivery = [
  'Choose the delivery of your first words from the completed thought at the operator expression level.',
  'Let the speaker finish the thought. Keep listening through mid-sentence pauses. When it is your turn, put the reaction into the answer itself. Never interrupt with a separate acknowledgment.',
  'A concrete setback gets a steady, concerned opening and a practical next step. A confirmed win gets audible warmth. When the SAME earlier obstacle clears, let relief come through immediately.',
  'When an approval is still outstanding, lead with what is pending. Reserve celebration for a confirmed outcome. Receive a correction plainly. Meet explicitly shared difficulty with gentle support.',
  'For routine questions answer directly. For ambiguity, hypothetical news, or a reversal, follow the latest meaning. Express this through pacing and emphasis; skip filler.',
].join(' ');

// One model call supplies event continuity and social judgment. The live
// voice model already has the delivery policy before any speech arrives.
async function appraiseMeetingEvent({apiKey,prior,context,group=false,issues=prior?[{anchor:prior}]:[],turn,signal}) {
  const result=await judge({apiKey,voice:true,signal,dialogue:{group,context,recentIssues:issues,latestUtterance:turn}});
  return {...result,sameIssue:result.issueIndex>=0};
}

function createMeetingAppraisal({ classify, available, publish, onDecision, acoustic=false, settleMs = 1050, captionMs = settleMs, group, lifetimeMs = 60000, now = Date.now }) {
  let issues = [], turnContext = [], state = 'steady', words = '', lastEnd = -1;
  let settle, expiry, generation = 0, count = 0, turnCalls = 0;
  const pending=new Map();
  const inFlight=()=>pending.has(generation);
  let latest, timing;
  function resolve() {
    if(decision || !words.trim())return Promise.resolve(decision);
    const revision=generation;
    clearTimeout(settle);
    // Both speculative reads can belong to partial captions. A provider
    // delegation may resolve the final revision once, within the same
    // per-minute and per-call budgets. Concurrent delegates share it.
    if(lastRequest!==revision)latest=assess(words.trim(),revision,true);
    return Promise.resolve(latest).then(()=>revision===generation ? decision : null);
  }
  function cancel() {
    for(const request of pending.values())request.abort();
    pending.clear();
  }
  const starts = [], revisions = [];
  let paused=!acoustic, lastRequest=-1, decision=null, previousRisk=false;
  let settled=!acoustic, possibleClose=false, lastCaptionAt;

  function express(next, openRisk = false) {
    if (state === next && previousRisk === openRisk) return;
    state = next;
    previousRisk = openRisk;
    if (available()) publish(next, openRisk);
  }
  function reset() {
    timing=undefined;
    generation++;
    clearTimeout(settle);
    clearTimeout(expiry);
    cancel();
    issues = [];
    turnContext = [];
    words = '';
    lastEnd = -1;
    decision=null;
    paused=!acoustic;
    settled=!acoustic;
    possibleClose=false;
    turnCalls = 0;
    express('steady');
  }
  async function assess(turn, revision, final=false) {
    if (!available() || !turn.length || lastRequest===revision || turnCalls >= (final?3:2)) return;
    // Late ASR fragments must not exhaust the allowance for fresh questions.
    // Bound retries separately, still inside the connection's total budget.
    const budget=turnCalls ? revisions : starts;
    while (budget.length && now() - budget[0] >= 60000) budget.shift();
    // A refused assessment has finished too. Otherwise reviewing() holds
    // the voice floor open waiting for a request that will never start.
    lastRequest=revision;
    if (budget.length >= 8 || count >= 100) return;
    budget.push(now());
    count++;
    turnCalls++;
    if(!acoustic)cancel();
    const request = new AbortController();
    const began=now();
    pending.set(revision,request);
    const deadline = setTimeout(() => request.abort(), 3500);
    try {
      const recent = turnContext.filter(issue => now() - issue.at < lifetimeMs);
      const result = await classify({ prior: recent[0]?.turn || null, issues: recent.map(({ anchor, turn }) =>
        anchor === turn ? { anchor } : { anchor, latest: turn }), turn, signal: request.signal });
      if (request.signal.aborted || !available() || !events.includes(result?.event)
          || !Number.isInteger(result.issueIndex) || result.issueIndex < -1 || result.issueIndex >= recent.length) return;
      // A caption can finish after the sound stops. Only the most recent
      // revision can suppress speech. A plausible closing can buy one short
      // pause for the revised assessment, never a veto over a question.
      if(!decision && valid(result))possibleClose=['close','pause'].includes(result.move);
      if (revision!==generation)return;
      if(valid(result)) {
        timing={interpretMs:now()-began,captionWaitMs:Math.max(0,began-lastCaptionAt),attempts:turnCalls};
        decision=result;
        onDecision?.(result,turn);
      }
      const matched = recent[result.issueIndex];
      const openRisk = Boolean(matched?.openRisk && now() - matched.at < lifetimeMs);
      const event = result.event;
      const next = { setback: 'concerned', progress: 'encouraged', resolved: openRisk ? 'relieved' : 'encouraged',
        strain: 'supportive', repair: 'accountable', routine: 'steady', unclear: 'steady' }[event];
      // Revisions of one utterance start from the same snapshot. A speculative
      // prefix must not create a second issue or permanently close the real one.
      issues = recent;
      if (event !== 'routine' && event !== 'unclear') {
        const updated = { anchor: matched?.anchor || turn, turn, at: now(),
          openRisk: event === 'setback' || (openRisk && event !== 'resolved') };
        issues = [updated, ...recent.filter(issue => issue !== matched)].slice(0, MAX_ISSUES);
        express(next, updated.openRisk);
      } else {
        express(next, openRisk);
      }
    } catch { /* A slow or unavailable classifier must never block speech. */ }
    finally { clearTimeout(deadline); pending.delete(revision); }
  }
  function hear(event) {
    if (!available() || typeof event.delta !== 'string' || !Number.isFinite(event.end_ms)) return;
    // GPT-Live also emits separators in silence. They must not spend the request budget or
    // cancel the completed sentence just as its appraisal is returning.
    if (!event.delta.trim()) {
      if (words && !words.endsWith(' ')) words += ' ';
      return;
    }
    if (event.end_ms < lastEnd) return;
    if (lastEnd < 0 || (!acoustic && event.start_ms - lastEnd > 1800)) {
      cancel();
      words = '';
      turnContext = issues;
      turnCalls = 0;
      decision=null;
    }
    lastEnd = event.end_ms;
    words = (words + event.delta).slice(-700);
    const punctuation=acoustic && /^[\s.,!?…]+$/.test(event.delta);
    if(punctuation && !/[.!?…]/.test(event.delta))return;
    if(punctuation && turnCalls)return;
    lastCaptionAt=now();
    decision=null;
    generation++;
    clearTimeout(settle);
    clearTimeout(expiry);
    expiry = setTimeout(reset, lifetimeMs).unref();
    schedule();
  }
  function schedule() {
    // A second pause on the same caption must not replace the in-flight
    // promise with a no-op just as a provider delegation starts waiting on it.
    if(!words.trim() || lastRequest===generation || turnCalls>=3)return;
    const clause=acoustic && /[.!?…]$/.test(words.trim());
    if(!paused)return;
    // If revisions are running hot, wait for sustained silence instead of
    // starting another provisional request on a partial caption.
    const solo=acoustic && group?.()===false;
    // When both reads saw partial captions, the provider sometimes takes
    // another second to delegate. Share its final attempt with a stable
    // solo caption after sustained silence. Never race a group addressee.
    const final=turnCalls===2;
    if(final && (!solo || !settled))return;
    if(!settled && (turnCalls || (!clause && !solo) || revisions.at(-4)>now()-60000))return;
    const revision=generation;
    clearTimeout(settle);
    // Live speech can trail the sound by several caption packets. Reserve
    // the final read for stable words instead of spending both attempts on
    // a rolling prefix. A sentence boundary can still take the fast path.
    // The pause and the caption stability window overlap. Restarting the
    // whole timer here made an already stable question wait twice.
    // Group review starts earlier. Reserve its second attempt for a
    // stable addressee instead of spending both on rolling ASR fragments.
    const stability=final ? Math.max(360,captionMs) :
      turnCalls && !solo ? Math.max(settleMs,captionMs*1.6,group?.()?480:0) : captionMs;
    // The audio floor already detected a pause. A stable solo caption can
    // start its first assessment now. Save the second for the final pause.
    const delay = acoustic && (final || !clause) ? Math.max(0,stability-(now()-lastCaptionAt)) : settleMs;
    settle=setTimeout(()=>{latest=assess(words.trim(),revision,final);},delay).unref();
  }
  // Audio boundaries revoke earlier results even before the next ASR token.
  function resume(newTurn) {
    timing=undefined;
    paused=false;
    settled=!acoustic;
    if(newTurn)possibleClose=false;
    decision=null;
    generation++;
    if(newTurn)cancel();
    clearTimeout(settle);
    if(newTurn) {words='';turnContext=issues;turnCalls=0;lastEnd=-1;}
  }
  // Reserve the second attempt for sustained silence, never a mid-word gap.
  function pause(final=true) {paused=true;settled=final;schedule();}
  return {hear,reset,resume,pause,resolve,decision:()=>decision,timing:()=>decision && timing,
    inFlight,
    reviewing:()=>!decision && !!words.trim() && (inFlight() || lastRequest!==generation && turnCalls<2),
    checkingClose:()=>possibleClose && !decision};
}

module.exports = { appraiseMeetingEvent, createMeetingAppraisal, conversationalVoice, openingDelivery };
