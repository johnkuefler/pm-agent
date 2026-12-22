'use strict';

function pcmLevel(pcm) {
  const count = pcm.length >> 1;
  let energy = 0;
  for (let i = 0; i < count; i++) energy += pcm.readInt16LE(i * 2) ** 2;
  return count ? Math.sqrt(energy / count) : 0;
}

// ASR is a hint about syntax, never a substitute for measured silence. A late
// transcript must not reopen a turn that was already released.
function pauseFor(words, fallback, detail, direct) {
  if(detail==='thinking')return 3500;
  if(detail==='unfinished')return 2200;
  if(words.trim().endsWith('?'))return direct ? 640 : 820;
  return fallback;
}

// Measure the caller's silence on the input sample clock. A network stall is
// not a pause. Keep a complete candidate opening until the speaker has finished.
function createVoiceFloor({ send, current, delivered, waitingForLine, reading, progress, reviewing, inFlight, appraisal, endTurn, resume, pause, checkingClose, interrupt, onTiming, now = Date.now, pauseMs = 1080, direct = false, group, recoverInvitation, nativeReply }) {
  let quietMs, inputMs, lastDelivery, playbackEnd, warned, pending, onset, stale;
  const playing=()=>now()<Math.max(lastDelivery+500,playbackEnd);
  let noise, windowMin, windowMs, outputQuiet, lastVoicedOutput, speechMs;
  let words, holding, extended, silent, paused, releasedAt;
  let waitingForAudio, lookupPending, dictation, invitation, expected;
  function closeExpected(){
    if(expected && waitingForAudio!==false && !silent)stats.missedInvites=(stats.missedInvites||0)+1;
    expected=false;
  }
  function invited(decision){
    // ASR often completes after the floor opens. Count that decision on
    // the same acoustic turn, including replies already released.
    if(expected || holding || silent || !decision?.invited || !Number.isFinite(releasedAt))return;
    expected=true;
    stats.invitedTurns=(stats.invitedTurns||0)+1;
    if(waitingForAudio!==false && (group?.() || direct && decision.move==='chat') &&
       !lookupPending && !waitingForLine?.())invitation=decision;
  }
  const stats = {turns:0, yields:0, extendedPauses:0, onsetSamples:0, onsetFast:0,
    lookupSubmissions:0, lookupAudio:0};
  const review=require('../../runtime/reply-checks').voiceChecks(stats);
  // Compare the actual caption with the reviewed text, ignoring only
  // typography. Stop on an acoustic boundary so the final word can finish.
  const letters=text=>String(text||'').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
  function submitted(text,sourceMismatch,started,compose=false,recover) {
    invitation=null;
    dictation=compose ? {target:letters(text),caption:''} : null;
    // Input can stall between classification and submission.
    pending=[];
    onset=null;
    stats.lookupSubmissions++;
    lookupPending = {started,at:now(),recover,opening:recover && letters(text)};
    review.submit(text,sourceMismatch);
  }
  function reset() {
    closeExpected();
    invitation=null;
    review.reset();
    dictation=null;
    waitingForAudio = lookupPending = false;
    words = '';
    paused = false;
    releasedAt = -Infinity;
    holding = false;
    silent = false;
    extended = false;
    quietMs = outputQuiet = windowMin = Infinity;
    playbackEnd = lastDelivery = lastVoicedOutput = -Infinity;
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
    // A delegated turn can generate speculative audio before its checked
    // wording arrives. Drop both streams, including any buffered opening.
    if (waitingForLine?.(audible)) {
      if(audible && !stale) {
        interrupt?.(true);
        stale=true;
      }
      return;
    }
    if(dictation) {
      if(event.type==='session.output_transcript.delta') {
        if(dictation.complete && letters(event.delta))return;
        dictation.caption=(dictation.caption+letters(event.delta)).slice(-1800);
        dictation.complete=dictation.caption===dictation.target;
      } else if(audible && dictation.complete)dictation.voiced=true;
    }
    send(event, audible);
    review.delivered(event,audible);
    if(event.type==='session.output_transcript.delta')delivered?.(event);
    if (!audible) return;
    invitation=null;
    lastDelivery = now();
    // Buffered PCM can be released in a burst. The last packet may be
    // old while the browser still has most of the answer left to play.
    const duration=Buffer.byteLength(event.delta,'base64')/48;
    playbackEnd=(playbackEnd>lastDelivery ? playbackEnd : lastDelivery+100)+duration;
    // Count first audible relay output, including the caller's measured pause.
    // Captions, silence and buffered audio that never left the relay do not qualify.
    // A progress phrase is neither an ordinary reply nor the lookup result.
    if (waitingForAudio !== false && (lookupPending || !progress?.())) {
      stats.onsetSamples++;
      const onsetMs = waitingForAudio + lastDelivery - releasedAt;
      if(!lookupPending){
        stats.ordinaryTurns=(stats.ordinaryTurns||0)+1;
        if(onsetMs<2000)stats.ordinaryFast=(stats.ordinaryFast||0)+1;
        if(onsetMs<1500)stats.conversationFast=(stats.conversationFast||0)+1;
      }else{
        stats.lookupStarts=(stats.lookupStarts||0)+1;
        if(onsetMs<3000)stats.lookupFast=(stats.lookupFast||0)+1;
      }
      if (onsetMs < 1500) stats.onsetFast++;
      // The first audio may precede the lookup, for example an acknowledgment.
      // Only split the time when a result was submitted before this packet.
      const read = lookupPending;
      onTiming?.({onsetMs:Math.round(onsetMs),quietMs:Math.round(waitingForAudio),
        ...(Number.isFinite(read?.started) && {
          beforeReadMs:Math.round(onsetMs-(lastDelivery-read.started)),
          readMs:read.at-read.started,afterReadMs:lastDelivery-read.at
        })});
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
    const shared=group?.();
    // A pending answer is as vulnerable to a single hot microphone frame
    // as active playback. Apply the same interruption test during the read.
    const protecting=lookupPending || reading?.();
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
      // A single loud frame from a second microphone used to throw away
      // the pending answer and restart the entire review. Freeze the pause
      // during a transient, but never release into an emerging interruption.
      const confirm = playing() || protecting ? 100 : shared && (holding || invitation) && quietMs>=180 ? 60 : 0;
      if (aboveNoise && speechMs>=confirm) { quietMs = 0; voiced = true; }
      else if (!aboveNoise) quietMs += ms;
    }
    if (voiced) {
      invitation=null;
      dictation=null;
      if (!holding){closeExpected();review.finish(playing());}
      waitingForAudio = lookupPending = false;
      if (!holding || paused) resume?.(!holding);
      holding=true; paused=false; silent=false; releasedAt=-Infinity;
    }
    if ((shared || protecting) && speechMs && !voiced) return;
    // One reminder on the live input clock only. Never replay audio or
    // carry an invitation across new speech, a revised caption or a read.
    if (invitation && quietMs-waitingForAudio>=1400) {
      const original=invitation;
      invitation=null;
      if (!silent && !holding && original===appraisal?.() && !waitingForLine?.() && !lookupPending)
        recoverInvitation?.(original);
    }
    // A provider can finish a withheld utterance and ignore the checked
    // response. Only retry on a live silent input stream before any playback.
    if (!holding && !silent && lookupPending?.recover && now()-lookupPending.at>=2800 &&
        now()-lastVoicedOutput>360) {
      const recover=lookupPending.recover;
      lookupPending.recover=null;
      recover();
    }
    if (holding && !paused && quietMs>=180) {paused=1;pause?.(false,inputMs-quietMs);}
    if (voiced && playing()) {
      stats.yields++;
      send({ type: 'nora.yield' });
      playbackEnd = lastDelivery = -Infinity;
      discard();
    }
    // The two streams aren't frame-aligned. A candidate beginning on the
    // caller's final syllable is intact. Continuing human speech supersedes it.
    if (voiced && onset !== null && inputMs - quietMs - onset > 220) discard();
    const normal = holding ? pauseFor(words, pauseMs, appraisal?.()?.detail,direct) : pauseMs;
    // In direct calls the last word often arrives around a second after
    // the audio. Use that pause to stabilize it instead of classifying a
    // partial name. Punctuation and provider requests can still start early.
    const waitForTail=direct && !shared && !words.trim().endsWith('?');
    if (holding && paused===1 && quietMs>=Math.min(waitForTail ? pauseMs : 450,normal)) {paused=2;pause?.(true);}
    const threshold = holding && normal===pauseMs && checkingClose?.() ? pauseMs+950 : normal;
    // Delay the provider's go-ahead only while the current question is
    // being assessed. A delegation already in progress owns its own wait.
    const assessing=holding && paused===2 && !lookupPending && !waitingForLine?.() && reviewing?.();
    if (holding && !extended && quietMs >= pauseMs && threshold > pauseMs) {
      // Count the pause even if the caller continues and finishes with a question.
      stats.extendedPauses++;
      extended = true;
    }
    // A current assessment has its own 3.5s deadline, measured from
    // request start. Keep the shorter caption wait for unsent work.
    // The live model often begins before the last ASR revision. Keep
    // that audio intact through the natural pause, without serializing
    // two models. Keep the group addressee check while it is running.
    const prepared=assessing && nativeReply?.() && !checkingClose?.() && pending.some(([,audible])=>audible);
    const solo=direct && !shared;
    const waitMs=solo ? (prepared?0:inFlight?.()?5000:2600) : prepared ? (inFlight?.()?1500:1250) : 1800;
    const waiting=assessing && quietMs<waitMs;
    if (holding && quietMs >= threshold && !waiting) {
      stats.turns++;
      holding = false;
      extended = false;
      silent = endTurn?.(warned && !pending.length,words,pending.some(([,audible])=>audible)) === 'quiet';
      releasedAt = now();
      waitingForAudio = silent ? false : quietMs;
      invited(appraisal?.());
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
    if (outputQuiet >= 160 || now() - lastVoicedOutput > 360) {
      stale = false;
      if(dictation?.voiced) {
        silent=true;
        return;
      }
    }
    if (audible) {
      lastVoicedOutput = now();
      outputQuiet = 0;
    }
    // An interrupted opening and the checked restart can run together
    // with no silence between them. The matching new caption precedes
    // its audio. Do not throw away that restart and replay it seconds later.
    if (stale && lookupPending?.opening && event.type==='session.output_transcript.delta'){
      const start=letters(event.delta);
      if(start && lookupPending.opening.startsWith(start))stale=false;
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
    if (lastDelivery>=releasedAt) {
      send({type:'nora.yield'});
      playbackEnd = lastDelivery = -Infinity;
    }
    return true;
  }
  const idle=()=>!holding && current() && (!silent || appraisal?.()?.move==='pause') && !playing() && !lookupPending &&
    !waitingForLine?.() && !reviewing?.() && (!waitingForAudio || (!expected && now()-releasedAt>5000)) && quietMs>1500 && now()-lastDelivery>2000;
  return { input, output, reset, hear, suppress, submitted, idle, invited, released:()=>!holding && Number.isFinite(releasedAt), talking:()=>holding || playing(),
    finishingSpeech:()=>!holding && playing(),
    bufferedReply:()=>holding && !silent && !stale && pending.some(([,audible])=>audible), openCue(){
    closeExpected();waitingForAudio=false;silent=false;dictation=null;invitation=null;
  }, finish:review.finish, stats };
}
module.exports = { createVoiceFloor };
