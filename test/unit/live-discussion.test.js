'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { observeAudience, liveDiscussion } = require('../../src/surfaces/meeting/live-discussion');
const { parseRecallTranscriptEvent } = require('../../src/surfaces/meeting/recall-events');
const { appendLiveTranscript, transcriptStartsWith } = require('../../src/surfaces/meeting/transcript-checkpoint');

const origin = Date.now() - 60000;
const timestamp = relative => ({ relative, absolute: new Date(origin + relative * 1000).toISOString() });
function participant(session, type, seconds, recording = 'room') {
  observeAudience(session, { event: 'participant_events.' + type,
    data: { recording: { id: recording }, data: { timestamp: timestamp(seconds) } } });
}
function row(text, seconds, id = 1, recording = 'room') {
  return parseRecallTranscriptEvent({ event: 'transcript.data', data: { bot: { id: 'bot' },
    recording: { id: recording }, data: { participant: { name: 'Pat', id },
      words: [{ text, start_timestamp: { relative: seconds } }] } } }).utterance;
}
const financial = text => text.includes('confidential budget');

test('unmute includes only eligible finalized words heard by the current audience', () => {
  const session = { transcript: [row('early', 1), row('eligible', 7), row('confidential budget', 8),
    row('unknown speaker', 9, 2), row('another meeting', 10, 1, 'other'),
    { ...row('own playback', 11), speaker: 'Nora (AI assistant)' },
    { ...row('own playback with a human label', 12), is_assistant: true },
    row('own playback with a reserved id', 13, 2147483647)] };
  const allowed = id => id === 1 || id === 2147483647;
  assert.equal(liveDiscussion(session, financial, allowed), '');
  participant(session, 'join', 5);
  participant(session, 'speech_on', 10);
  participant(session, 'join', 4);
  const context = liveDiscussion(session, financial, allowed);
  assert.match(context, /eligible/);
  assert.doesNotMatch(context, /early|budget|unknown speaker|another meeting|own playback/);
  assert.equal(liveDiscussion(session, undefined), '');
  let reset = 0;
  session.voiceClientWs = { close() { reset++; } };
  participant(session, 'join', 15);
  session.transcript.push(row('late delivery from old audience', 12));
  assert.equal(reset, 1);
  assert.equal(liveDiscussion(session, financial, allowed), '');
  session.transcript.push(row('new audience', 16));
  assert.match(liveDiscussion(session, financial, allowed), /new audience/);
});

test('long meetings retain bounded early decisions and recent remarks', () => {
  const session = { transcript: Array.from({ length: 300 }, (_, i) => row(
    (i === 2 ? 'We agreed on Silver Orchard.' : 'Meeting remark ' + i) + ' other words'.repeat(24), i)) };
  participant(session, 'join', 0);
  const context = liveDiscussion(session, financial);
  assert.ok(context.length <= 20100);
  assert.match(context, /agreed on Silver Orchard/);
  assert.match(context, /Meeting remark 299/);
});

test('a checkpoint conflict reload preserves utterances received during that reload', async () => {
  const first = { text: 'first', speaker: 'Ali' };
  const next = { text: 'second' };
  const session = { transcript: [first] };
  const persistedCounts = new Map();
  const writes = [];
  const db = {
    async appendTranscript(bot, end, rows, expected) {
      writes.push({ rows, expected });
      return { applied: writes.length === 2, utterance_count: 2 };
    },
    async getTranscript() {
      session.transcript.push(next);
      return { transcript: [{ speaker: 'Ali', text: 'first' }] };
    }
  };
  await appendLiveTranscript({ botId: 'bot', session, db, persistedCounts, transcriptStartsWith });
  assert.deepEqual(writes[1], { expected: 1, rows: [next] });
  assert.deepEqual(session.transcript, [first, next]);
  assert.equal(persistedCounts.get('bot'), 2);
});
