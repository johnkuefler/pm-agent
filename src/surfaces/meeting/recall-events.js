'use strict';

const crypto = require('crypto');

function clean(value) {
  return String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
}

// Recall reserves this participant ID for the meeting agent's outbound audio.
// A participant display name (even "Nora") is never proof of identity.
function speakerFields(participant) {
  if (String(participant.id) === '2147483647') {
    return { speaker: 'Nora (AI assistant)', is_assistant: true, participant_id: participant.id };
  }
  return { speaker: clean(participant.name) || 'Participant', ...(participant.is_bot === true && { is_bot: true }) };
}

function relativeTimestamp(word, edge) {
  const value = word?.[`${edge}_timestamp`]?.relative;
  return Number.isFinite(Number(value)) ? Number(value) : null;
}

function recallUtteranceSourceId({ transcriptId, participant, words, text }) {
  const first = words?.[0];
  const last = words?.at(-1);
  const start = relativeTimestamp(first, 'start');
  const end = relativeTimestamp(last, 'end');
  const identity = JSON.stringify({
    transcript_id: clean(transcriptId) || null,
    participant_id: participant?.id ?? null,
    participant_name: clean(participant?.name) || null,
    start,
    end,
    fallback_text: start == null && end == null
      ? (words || []).map(word => clean(word?.text)).filter(Boolean).join(' ') || clean(text) : null,
  });
  return `recall:${crypto.createHash('sha256').update(identity).digest('hex').slice(0, 32)}`;
}

function parseRecallTranscriptEvent(event = {}, { now = new Date() } = {}) {
  if (event.event !== 'transcript.data') return null;
  const data = event.data?.data || {};
  const words = Array.isArray(data.words) ? data.words : [];
  const text = words.map(word => clean(word?.text)).filter(Boolean).join(' ')
    || clean(data.text);
  if (!text) return null;
  const participant = data.participant || {};
  const botId = clean(event.data?.bot?.id || event.data?.bot_id || event.bot_id);
  const transcriptId = clean(event.data?.transcript?.id || event.data?.transcript_id);
  return {
    bot_id: botId || null,
    utterance: {
      ...speakerFields(participant),
      text,
      timestamp: new Date(now).toISOString(),
      ...(event.data?.recording?.id && Number.isFinite(words[0]?.start_timestamp?.relative)
        ? { recording_id: event.data.recording.id, start_seconds: words[0].start_timestamp.relative,
          ...(Number.isFinite(words.at(-1)?.end_timestamp?.relative) && { end_seconds: words.at(-1).end_timestamp.relative }),
          participant_id: participant.id ?? null, spoken_at: words[0].start_timestamp.absolute || null } : {}),
      source: 'recall',
      source_id: recallUtteranceSourceId({ transcriptId, participant, words, text }),
    },
  };
}

function parseRecallStatusEvent(event = {}, { now = new Date() } = {}) {
  const modernEventCode = event.data?.bot?.id && /^bot\.[a-z_]+$/i.test(clean(event.event))
    ? clean(event.event).replace(/^bot\./, '') : '';
  const modernCode = clean(event.data?.data?.code || modernEventCode);
  const legacyCode = clean(event.data?.status?.code);
  const code = modernCode || legacyCode;
  const botId = clean(event.data?.bot?.id || event.data?.bot_id || event.bot_id);
  if (!code || !botId) return null;
  const updatedAt = event.data?.data?.updated_at || event.data?.status?.created_at || now;
  return { bot_id: botId, code, updated_at: new Date(updatedAt).toISOString() };
}

function closeVoiceWindow(session, end = Date.now()) {
  if (!Number.isFinite(session.voiceStartedAt)) return;
  session.previousVoiceWindow = { start: session.voiceStartedAt, end };
  delete session.voiceStartedAt;
}

function appendUniqueUtterance(transcript, utterance, session) {
  if (!Array.isArray(transcript) || !utterance?.text) return false;
  if (utterance.source_id && transcript.some(item => item?.source_id === utterance.source_id)) {
    return false;
  }
  // A late line from before unmute must not become the question for a greeting.
  if (session) {
    const at = Date.parse(utterance.spoken_at);
    const previous = session.previousVoiceWindow;
    const duration = (utterance.end_seconds - utterance.start_seconds) * 1000;
    if (!session.muted && session.voiceClientWs && at >= session.voiceStartedAt) {
      utterance.voice_window = session.voiceStartedAt;
    } else {
      // Finals can arrive after mute or reconnect. Require the entire utterance to fit.
      utterance.voice_window = previous && at >= previous.start && duration >= 0 && at + duration <= previous.end
        ? previous.start : null;
    }
  }
  transcript.push(utterance);
  return true;
}

// A fallback is only eligible for Nora's side of an exchange. These rows are
// created by the server from the live voice stream, never from client text.
function playbackRow(row) {
  return row?.source === 'voice_playback' && row.is_assistant === true &&
    String(row.participant_id) === '2147483647' && row.source_id?.startsWith('voice_playback:') &&
    row.recording_id && Number.isFinite(row.voice_window) && Number.isFinite(row.start_seconds) &&
    Number.isFinite(row.end_seconds) && row.end_seconds > row.start_seconds && Boolean(row.text?.trim());
}

function uncoveredPlayback(rows, candidate) {
  if (!playbackRow(candidate)) return false;
  return !rows.some(row => {
    if (row?.source_id === candidate.source_id) return true;
    if (row?.source !== 'recall' || !row.is_assistant || row.recording_id !== candidate.recording_id ||
        !Number.isFinite(row.start_seconds)) return false;
    // Browser playback and meeting transcription have slightly different
    // clocks. Prefer Recall even when it spells numbers differently.
    if (row.voice_window != null && row.voice_window !== candidate.voice_window) return false;
    const end = row.end_seconds ?? row.start_seconds;
    if (end < candidate.start_seconds - 0.6 || row.start_seconds > candidate.end_seconds + 1.5) return false;
    // A short utterance can arrive over a second late. Never match across
    // a new human turn, even when the two answers were identical.
    return row.start_seconds <= candidate.end_seconds || !rows.some(next =>
      !next?.is_assistant && next?.recording_id === candidate.recording_id &&
      next.start_seconds >= candidate.end_seconds && next.start_seconds < row.start_seconds);
  });
}

function finishPlayback(session) {
  session?.flushPlaybackCaptions?.();
  if (!session?.playbackCaptions?.length) return 0;
  const confirmed = session.playbackCaptions.length;
  // Checkpoints are append-only. Presentation and review use spoken order.
  session.transcript ||= [];
  for (const candidate of session.playbackCaptions) {
    if (uncoveredPlayback(session.transcript, candidate)) session.transcript.push(candidate);
  }
  session.playbackCaptions = [];
  return confirmed;
}

function mergeKeyedTranscriptHistories(durable, current) {
  const retained = Array.isArray(durable) ? durable : [];
  const live = Array.isArray(current) ? current : [];
  if (![...retained, ...live].every(item => clean(item?.source_id))) return null;
  const merged = retained.map(item => ({ ...item }));
  const seen = new Set(merged.map(item => item.source_id));
  for (const item of live) {
    if (seen.has(item.source_id)) continue;
    seen.add(item.source_id);
    merged.push({ ...item });
  }
  return merged;
}

function recordingStartedAt(bot = {}) {
  const change = (bot.status_changes || []).find(item => item.code === 'in_call_recording');
  return change?.created_at || bot.join_at || null;
}

function botDoneAt(bot = {}) {
  return (bot.status_changes || []).findLast(item => item.code === 'done')?.created_at || null;
}

function transcriptArtifact(bot = {}) {
  for (const recording of bot.recordings || []) {
    const transcript = recording.media_shortcuts?.transcript;
    if (transcript?.data?.download_url) return transcript;
  }
  return null;
}

function recallDownloadToUtterances(entries, { transcriptId = '', startedAt = null, recordingId } = {}) {
  const baseMs = startedAt ? new Date(startedAt).getTime() : NaN;
  return (Array.isArray(entries) ? entries : []).map((entry, index) => {
    const words = Array.isArray(entry?.words) ? entry.words : [];
    const text = words.map(word => clean(word?.text)).filter(Boolean).join(' ') || clean(entry?.text);
    if (!text) return null;
    const participant = entry.participant || {};
    const relative = relativeTimestamp(words[0], 'start');
    const at = Number.isFinite(baseMs) && relative != null
      ? new Date(baseMs + (relative * 1000)) : new Date(index);
    return {
      ...speakerFields(participant),
      text,
      timestamp: at.toISOString(),
      ...(recordingId && relative != null && { recording_id: recordingId, start_seconds: relative,
        end_seconds: relativeTimestamp(words.at(-1), 'end') ?? relative }),
      source: 'recall',
      source_id: recallUtteranceSourceId({ transcriptId, participant, words, text }),
    };
  }).filter(Boolean);
}

function mergeAuthoritativeRecallTranscript(authoritative, local) {
  // Recall downloads do not know when Nora was unmuted. Preserve matching live
  // evidence only. A newly recovered line cannot establish a voice window.
  const live = new Map((Array.isArray(local) ? local : []).filter(row =>
    row?.source === 'recall' && row.source_id && row.voice_window !== undefined).map(row => [row.source_id, row]));
  const combined = (Array.isArray(authoritative) ? authoritative : []).map(item => {
    const row = live.get(item.source_id);
    if (!row || item.text !== row.text) return { ...item };
    const { recording_id, participant_id, start_seconds, end_seconds, spoken_at, voice_window } = row;
    return { ...item, recording_id, participant_id, start_seconds, end_seconds, spoken_at, voice_window,
      ...(row.is_bot && { is_bot: true }) };
  });
  const seen = new Set(combined.map(item => item.source_id).filter(Boolean));
  for (const item of Array.isArray(local) ? local : []) {
    if (item?.source === 'recall') continue;
    if (item?.source === 'voice_playback' && !uncoveredPlayback(combined, item)) continue;
    if (item?.source_id && seen.has(item.source_id)) continue;
    if (item?.source_id) seen.add(item.source_id);
    combined.push({ ...item });
  }
  return combined.map((item, index) => ({ item, index })).sort((left, right) => {
    const leftAt = new Date(left.item.timestamp || 0).getTime();
    const rightAt = new Date(right.item.timestamp || 0).getTime();
    if (Number.isFinite(leftAt) && Number.isFinite(rightAt) && leftAt !== rightAt) return leftAt - rightAt;
    return left.index - right.index;
  }).map(entry => entry.item);
}

module.exports = {
  recallUtteranceSourceId,
  parseRecallTranscriptEvent,
  parseRecallStatusEvent,
  closeVoiceWindow,
  finishPlayback, playbackRow,
  appendUniqueUtterance,
  mergeKeyedTranscriptHistories,
  recordingStartedAt,
  botDoneAt,
  transcriptArtifact,
  recallDownloadToUtterances,
  mergeAuthoritativeRecallTranscript,
};
