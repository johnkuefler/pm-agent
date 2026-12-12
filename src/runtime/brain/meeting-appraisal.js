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
async function appraiseMeetingEvent({apiKey,prior,issues=prior?[{anchor:prior}]:[],turn,signal}) {
  const result=await judge({apiKey,voice:true,signal,dialogue:{recentIssues:issues,latestUtterance:turn}});
  return {...result,sameIssue:result.issueIndex>=0};
}

function createMeetingAppraisal({ classify, available, publish, onDecision, acoustic=false, settleMs = 1050, lifetimeMs = 60000, now = Date.now }) {
  let issues = [], turnContext = [], state = 'steady', words = '', lastEnd = -1;
  let settle, expiry, pending, generation = 0, count = 0, turnCalls = 0;
  const starts = [];
  let paused=!acoustic, lastRequest=-1, decision=null, previousRisk=false;

  function express(next, openRisk = false) {
    if (state === next && previousRisk === openRisk) return;
    state = next;
    previousRisk = openRisk;
    if (available()) publish(next, openRisk);
  }
  function reset() {
    generation++;
    clearTimeout(settle);
    clearTimeout(expiry);
    pending?.abort();
    issues = [];
    turnContext = [];
    words = '';
    lastEnd = -1;
    decision=null;
    paused=!acoustic;
    turnCalls = 0;
    express('steady');
  }
  async function assess(turn, revision) {
    if (!available() || !turn.length || lastRequest===revision || turnCalls >= 2) return;
    while (starts.length && now() - starts[0] >= 60000) starts.shift();
    if (starts.length >= 8 || count >= 100) return;
    lastRequest=revision;
    starts.push(now());
    count++;
    turnCalls++;
    pending?.abort();
    const request = new AbortController();
    pending = request;
    const deadline = setTimeout(() => request.abort(), 3500);
    try {
      const recent = turnContext.filter(issue => now() - issue.at < lifetimeMs);
      const result = await classify({ prior: recent[0]?.turn || null, issues: recent.map(({ anchor, turn }) =>
        anchor === turn ? { anchor } : { anchor, latest: turn }), turn, signal: request.signal });
      if (request.signal.aborted || revision !== generation || !available() || !events.includes(result?.event)
          || !Number.isInteger(result.issueIndex) || result.issueIndex < -1 || result.issueIndex >= recent.length) return;
      if(valid(result)) {
        decision=result;
        onDecision?.(result);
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
    finally { clearTimeout(deadline); if (pending === request) pending = null; }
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
    if (lastEnd < 0 || event.start_ms - lastEnd > 1800) {
      pending?.abort();
      words = '';
      turnContext = issues;
      turnCalls = 0;
      decision=null;
    }
    lastEnd = event.end_ms;
    words = (words + event.delta).slice(-700);
    decision=null;
    generation++;
    clearTimeout(settle);
    clearTimeout(expiry);
    expiry = setTimeout(reset, lifetimeMs).unref();
    schedule();
  }
  function schedule() {
    if(!paused || !words.trim())return;
    const revision=generation;
    clearTimeout(settle);
    settle=setTimeout(()=>void assess(words.trim(),revision),settleMs).unref();
  }
  // Audio boundaries revoke earlier results even before the next ASR token.
  function resume(newTurn) {
    paused=false;
    decision=null;
    generation++;
    pending?.abort();
    clearTimeout(settle);
    if(newTurn) {words='';turnContext=issues;turnCalls=0;lastEnd=-1;}
  }
  function pause() {paused=true;schedule();}
  return {hear,reset,resume,pause,decision:()=>decision};
}

module.exports = { appraiseMeetingEvent, createMeetingAppraisal, conversationalVoice, openingDelivery };
