'use strict';

function pcmLevel(pcm) {
  const count = pcm.length >> 1;
  let energy = 0;
  for (let i = 0; i < count; i++) energy += pcm.readInt16LE(i * 2) ** 2;
  return count ? Math.sqrt(energy / count) : 0;
}

// Measure the caller's silence on the input sample clock. A network stall is
// not a pause. Keep a complete candidate opening until the speaker has finished.
function createVoiceFloor({ send, current, endTurn, interrupt, now = Date.now, pauseMs = 1080 }) {
  let quietMs, inputMs, lastDelivery, warned, pending, onset, stale;
  let noise, windowMin, windowMs, outputQuiet, lastVoicedOutput, speechMs;
  function reset() {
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
    if (audible) lastDelivery = now();
  }
  function input(base64) {
    if (!current()) { reset(); return; }
    const pcm = Buffer.from(base64, 'base64');
    const held = quietMs < pauseMs;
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
    if (voiced && now() - lastDelivery < 500) {
      send({ type: 'nora.yield' });
      lastDelivery = -Infinity;
      discard();
    }
    // The two streams aren't frame-aligned. A candidate beginning on the
    // caller's final syllable is intact. Continuing human speech supersedes it.
    if (voiced && onset !== null && inputMs - quietMs - onset > 220) discard();
    if (held && quietMs >= pauseMs) {
      endTurn?.(warned && !pending.length);
      for (const [event, audible] of pending) deliver(event, audible);
      pending = [];
      onset = null;
      warned = false;
    }
  }
  function output(event) {
    if (!current()) { reset(); return; }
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
    if (quietMs >= pauseMs) { deliver(event, audible); return; }
    if (pcm ? !audible && !pending.length : !event.delta?.trim()) return;
    if (pending.length >= 96) { discard(); return; }
    onset ??= inputMs;
    pending.push([event, audible]);
  }
  return { input, output, reset };
}
module.exports = { createVoiceFloor };
