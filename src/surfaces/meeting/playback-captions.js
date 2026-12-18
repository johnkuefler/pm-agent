'use strict';

const { randomUUID } = require('node:crypto');

// Recall can omit an entire brief answer. The Live audio deltas lack a clock,
// so associate captions with a single uninterrupted burst released by the floor.
// Only the browser knows which packets actually finished playing. It returns
// opaque receipts, never text, speaker identity or timestamps.
function createPlaybackCaptions({ session, current, onVisual, now = Date.now }) {
  const audience = session.discussionAudience;
  let burst;

  function flush() {
    const b = burst;
    burst = null;
    if (!b || b.invalid || b.pending.size || !b.start || !b.text.trim()) return;
    if(b.share && b.share===session.sharedWindow && b.view===b.share.view)onVisual?.(b.view,b.text.trim());
    const rows = session.playbackCaptions ||= [];
    const start = audience.since + (b.start - audience.at) / 1000;
    const spoken = new Date(b.start).toISOString();
    rows.push({
      source: 'voice_playback', source_id: 'voice_playback:' + b.id,
      is_assistant: true, participant_id: 2147483647, speaker: 'Nora (AI assistant)',
      recording_id: audience.recording, voice_window: b.window,
      spoken_at: spoken, timestamp: spoken, start_seconds: start,
      end_seconds: start + (b.end - b.start) / 1000, text: b.text.trim(),
    });
    if (rows.length > 256) rows.shift();
  }

  function active() {
    return audience?.recording && Number.isFinite(audience.since) && Number.isFinite(audience.at)
      && session.discussionAudience === audience && Number.isFinite(session.voiceStartedAt)
      && !session.muted && current();
  }

  function release(event, audible) {
    if (event.type === 'nora.yield') { burst = null; return event; }
    const audio = event.type === 'session.output_audio.delta' && audible;
    if ((!audio && event.type !== 'session.output_transcript.delta') || !event.delta || !active()) return event;
    const at = now();
    if (burst && (at - burst.last > 1000 || burst.window !== session.voiceStartedAt)) flush();
    const b = burst ||= { share:session.sharedWindow,view:session.sharedWindow?.view,id: randomUUID(), window: session.voiceStartedAt, text: '',
      pending: new Map(), captions: new Set(), packets: 0 };
    b.last = at;
    if (b.invalid) return event;
    if (!audio) {
      if (event.event_id && b.captions.has(event.event_id)) return event;
      if (event.event_id) b.captions.add(event.event_id);
      if (typeof event.delta !== 'string' || b.text.length + event.delta.length > 1600) b.invalid = true;
      else b.text += event.delta;
      return event;
    }
    // A lost receipt invalidates this burst. Never keep PCM, or an unbounded
    // queue of tokens if a camera is stalled or running older code.
    if (++b.packets > 320) { b.invalid = true; return event; }
    const playbackId = randomUUID();
    b.pending.set(playbackId, { at, duration: Buffer.byteLength(event.delta, 'base64') / 48 });
    return { ...event, playbackId };
  }

  function played(id) {
    const b = burst, packet = b?.pending.get(id);
    if (!packet || b.invalid || !active() || b.window !== session.voiceStartedAt) return;
    const end = now(), start = end - packet.duration;
    if (start < packet.at - 10 || end - packet.at > 5000 || start < Math.max(b.window, audience.at)) return;
    b.pending.delete(id);
    b.start = Math.min(b.start ?? start, start);
    b.end = end;
  }

  // A call without a lookup bridge still needs to recognize a follow-up.
  // The last burst is flushed at the end of the next human turn, so use
  // its receipts directly without creating a second conversation history.
  function recentReply(financial) {
    if (!active() || !financial || !burst?.start || burst.pending.size || burst.invalid ||
        burst.window!==session.voiceStartedAt || now()-burst.end>15000 || !burst.text.trim() ||
        financial(burst.text)) return;
    return {lastReply:burst.text.slice(-450)};
  }
  return { release, played, flush, recentReply };
}

module.exports = { createPlaybackCaptions };
