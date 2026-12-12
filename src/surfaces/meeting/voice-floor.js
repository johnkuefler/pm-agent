'use strict';

function pcmLevel(pcm) {
  const count = pcm.length >> 1;
  let energy = 0;
  for (let i = 0; i < count; i++) energy += pcm.readInt16LE(i * 2) ** 2;
  return count ? Math.sqrt(energy / count) : 0;
}

// ASR is a hint about syntax, never a substitute for measured silence. A late
// transcript must not reopen a turn that was already released.
function pauseFor(words, fallback) {
  const tail = words.trim().toLowerCase().replace(/[.,!…]+$/, '');
  if (/\b(?:let me (?:think|see|finish)|give me (?:a (?:second|moment)|a sec)|hang on|hold on|one second|i'm thinking)$/.test(tail)) return 3500;
  if (/\b(?:um+|uh+|erm+|and|or|but|because|if|so|then|the|a|to|with|for|about|like|actually|first|second|third|next up|number (?:one|two|three))$/.test(tail)
    || /(?:\b(?:first|second|firstly|secondly|number (?:one|two))[, :]|\b(?:two|three|four|[234]) (?:things|questions|items)\b)/.test(tail) && !/[?]$/.test(tail)) return 2200;
  if (tail.endsWith('?')) return 820;
  return fallback;
}

// Measure the caller's silence on the input sample clock. A network stall is
// not a pause. Keep a complete candidate opening until the speaker has finished.
function createVoiceFloor({ send, current, endTurn, resume, pause, checkingClose, interrupt, now = Date.now, pauseMs = 1080 }) {
  let quietMs, inputMs, lastDelivery, warned, pending, onset, stale;
  let noise, windowMin, windowMs, outputQuiet, lastVoicedOutput, speechMs;
  let words, holding, extended, silent, paused, releasedAt;
  let waitingForAudio, lookupPending;
  const stats = {turns:0, yields:0, extendedPauses:0, onsetSamples:0, onsetFast:0,
    lookupSubmissions:0, lookupAudio:0};
  const review=require('../../runtime/reply-checks').voiceChecks(stats);
  function submitted(text,sourceMismatch) {
    stats.lookupSubmissions++;
    lookupPending = true;
    review.submit(text,sourceMismatch);
  }
  function reset() {
    review.reset();
    waitingForAudio = lookupPending = false;
    words = '';
    paused = false;
    releasedAt = -Infinity;
    holding = false;
    silent = false;
    extended = false;
    quietMs = outputQuiet = windowMin = Infinity;
    lastDelivery = lastVoicedOutput = -Infinity;
    inputMs = noise = windowMs = speechMs = 0;
    onset = null;
    warned = stale = false;
    pending = [];
  }
  reset();

  function discard() {
    if (!warned) interrupt?.();
    warned = stale = true;
    pending = [];
    onset = null;
  }
  function deliver(event, audible) {
    if (!current()) return;
    send(event);
    review.delivered(event,audible);
    if (!audible) return;
    lastDelivery = now();
    // Count first audible relay output, including the caller's measured pause.
    // Captions, silence and buffered audio that never left the relay do not qualify.
    if (waitingForAudio !== false) {
      stats.onsetSamples++;
      if (waitingForAudio + lastDelivery - releasedAt < 1500) stats.onsetFast++;
      waitingForAudio = false;
    }
    if (lookupPending) {
      stats.lookupAudio++;
      lookupPending = false;
    }
  }
  function input(base64) {
    if (!current()) { reset(); return; }
    const pcm = Buffer.from(base64, 'base64');
    let voiced = false;
    for (let pos = 0; pos < pcm.length; pos += 960) {
      const frame = pcm.subarray(pos, pos + 960);
      const ms = frame.length / 48, rms = pcmLevel(frame);
      inputMs += ms;
      windowMin = Math.min(windowMin, rms);
      windowMs += ms;
      if (windowMs >= 1500) {
        noise = windowMin;
        windowMin = Infinity;
        windowMs = 0;
      }
      // A single click or breath during playback used to cancel the rest of the sentence.
      // Confirm sustained input on the audio clock, independent of packet boundaries.
      const aboveNoise = rms > Math.max(160, noise * 2.3);
      speechMs = aboveNoise ? speechMs + ms : 0;
      if (aboveNoise && (now() - lastDelivery >= 500 || speechMs >= 100)) { quietMs = 0; voiced = true; }
      else quietMs += ms;
    }
    if (voiced) {
      if (!holding)review.finish(now()-lastDelivery<500);
      waitingForAudio = lookupPending = false;
      if (!holding || paused) resume?.(!holding);
      holding=true; paused=false; silent=false; releasedAt=-Infinity;
    }
    if (holding && !paused && quietMs>=180) {paused=1;pause?.(false);}
    if (holding && paused===1 && quietMs>=900) {paused=2;pause?.(true);}
    if (voiced && now() - lastDelivery < 500) {
      stats.yields++;
      send({ type: 'nora.yield' });
      lastDelivery = -Infinity;
      discard();
    }
    // The two streams aren't frame-aligned. A candidate beginning on the
    // caller's final syllable is intact. Continuing human speech supersedes it.
    if (voiced && onset !== null && inputMs - quietMs - onset > 220) discard();
    const normal = holding ? pauseFor(words, pauseMs) : pauseMs;
    const threshold = holding && normal===pauseMs && checkingClose?.() ? pauseMs+950 : normal;
    if (holding && !extended && quietMs >= pauseMs && threshold > pauseMs) {
      // Count the pause even if the caller continues and finishes with a question.
      stats.extendedPauses++;
      extended = true;
    }
    if (holding && quietMs >= threshold) {
      stats.turns++;
      holding = false;
      extended = false;
      silent = endTurn?.(warned && !pending.length,words,pending.some(([,audible])=>audible)) === 'quiet';
      releasedAt = now();
      waitingForAudio = silent ? false : quietMs;
      if (silent)stats.quietTurns=(stats.quietTurns||0)+1;
      if (silent)review.reset();
      else review.start();
      words = '';
      if (!silent) for (const [event, audible] of pending) deliver(event, audible);
      pending = [];
      onset = null;
      warned = false;
    }
  }
  function output(event) {
    if (!current()) { reset(); return; }
    if (silent) return;
    const pcm = event.type === 'session.output_audio.delta' ? Buffer.from(event.delta, 'base64') : null;
    const audible = pcm && pcmLevel(pcm) > 125;
    if (pcm && !audible) outputQuiet += pcm.length / 48;
    // Clear a superseded phrase at an acoustic boundary. Acknowledgments and
    // captions have independent timing and cannot delimit a spoken sentence.
    if (outputQuiet >= 160 || now() - lastVoicedOutput > 360) stale = false;
    if (audible) {
      lastVoicedOutput = now();
      outputQuiet = 0;
    }
    if (stale) return;
    if (!holding) { deliver(event, audible); return; }
    if (pcm ? !audible && !pending.length : !event.delta?.trim()) return;
    if (pending.length >= 96) { discard(); return; }
    onset ??= inputMs;
    pending.push([event, audible]);
  }
  function hear(delta) {
    if (typeof delta !== 'string') return;
    if (holding) words = (words + delta).slice(-180);
  }
  function suppress() {
    if (holding || silent || !current() || now()-releasedAt>=1200)return false;
    silent = true;
    review.reset();
    waitingForAudio = lookupPending = false;
    stats.quietTurns=(stats.quietTurns||0)+1;
    if (lastDelivery>=releasedAt) send({type:'nora.yield'});
    return true;
  }
  return { input, output, reset, hear, suppress, submitted, finish:review.finish, stats };
}
module.exports = { createVoiceFloor };
