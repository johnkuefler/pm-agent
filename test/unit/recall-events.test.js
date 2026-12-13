'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { parseRecallTranscriptEvent, parseRecallStatusEvent,
  appendUniqueUtterance, mergeKeyedTranscriptHistories, recallDownloadToUtterances,
  mergeAuthoritativeRecallTranscript } = require('../../src/surfaces/meeting/recall-events');

function transcriptEvent(text = 'hello there') {
  return {
    event: 'transcript.data',
    data: {
      bot: { id: 'bot-1' },
      transcript: { id: 'transcript-1' },
      data: {
        participant: { id: 7, name: 'Lydia' },
        words: text.split(' ').map((word, index) => ({
          text: word,
          start_timestamp: { relative: index },
          end_timestamp: { relative: index + 0.5 },
        })),
      },
    },
  };
}

test('Recall transcript replays and revisions retain one stable source identity', () => {
  const first = parseRecallTranscriptEvent(transcriptEvent(), {
    now: new Date('2026-08-12T10:00:00Z'),
  });
  const replay = parseRecallTranscriptEvent(transcriptEvent(), {
    now: new Date('2026-08-12T10:01:00Z'),
  });
  const revision = parseRecallTranscriptEvent(transcriptEvent('hello again'), {
    now: new Date('2026-08-12T10:02:00Z'),
  });
  assert.equal(first.bot_id, 'bot-1');
  assert.equal(first.utterance.source_id, replay.utterance.source_id);
  assert.equal(first.utterance.source_id, revision.utterance.source_id);
  const transcript = [];
  assert.equal(appendUniqueUtterance(transcript, first.utterance), true);
  assert.equal(appendUniqueUtterance(transcript, replay.utterance), false);
  assert.equal(transcript.length, 1);
});

test('outgoing Recall speech survives replay, download and restart without becoming a request', async () => {
  const { createMeetingTranscriptHydrator } = require('../../src/surfaces/meeting/transcript-checkpoint');
  const { transcriptChunks, validateNotes } = require('../../src/surfaces/meeting/assistance-model');
  const { discussionLine } = require('../../src/surfaces/meeting/live-discussion');
  const event = transcriptEvent('I will create a task');
  event.data.recording = { id: 'rec' };
  event.data.data.participant = { id: 2147483647, name: null };
  const reply = parseRecallTranscriptEvent(event).utterance;
  assert.equal(reply.speaker, 'Nora (AI assistant)');
  assert.equal(reply.is_assistant, true);
  const [recovered] = recallDownloadToUtterances([event.data.data], { transcriptId: 'transcript-1' });
  assert.equal(recovered.is_assistant, true);
  assert.equal(recovered.speaker, reply.speaker);
  const transcript = [reply];
  assert.equal(appendUniqueUtterance(transcript, recovered), false);
  event.data.data.participant = { id: '2147483647', name: 'Agent' };
  assert.equal(parseRecallTranscriptEvent(event).utterance.is_assistant, true);
  assert.equal(discussionLine({ ...reply, speaker: 'Agent' }, { recording: 'rec', since: 0 }, () => false), '');
  event.data.data.participant = { id: 23, name: 'Nora' };
  const human = parseRecallTranscriptEvent(event).utterance;
  assert.equal(human.is_assistant, undefined);
  assert.equal(appendUniqueUtterance(transcript, human), true);
  const session = {};
  await createMeetingTranscriptHydrator({ getTranscript: async () => ({ transcript }), persistedCounts: new Map() })('bot-1', session);
  assert.deepEqual(session.transcript, transcript);
  assert.deepEqual(session.buffer, ['Nora: I will create a task']);
  assert.deepEqual(transcriptChunks(transcript).flat().map(row => row.index), [1]);
  const todos = [0, 1].map(source_index => ({ source_index, quote: reply.text, text: 'Create task' }));
  assert.deepEqual(validateNotes({ summary: '', todos }, transcript).todos.map(item => item.source_index), [1]);
});

test('two different text-only finals keep separate identities across retries and download', () => {
  const transcript = [];
  const event = transcriptEvent();
  const entries=['Yes', 'No', 'No'].map(text=>({participant:{id:2147483647},text}));
  for (const entry of entries) {
    event.data.data=entry;
    appendUniqueUtterance(transcript,parseRecallTranscriptEvent(event).utterance);
  }
  const downloaded=recallDownloadToUtterances(entries,{transcriptId:'transcript-1'});
  assert.equal(downloaded.length,3);
  for(const row of downloaded) assert.equal(appendUniqueUtterance(transcript,row),false);
  assert.deepEqual(transcript.map(row=>[row.text,row.is_assistant]),[['Yes',true],['No',true]]);
});

test('current and legacy Recall completion events both parse', () => {
  const modern = parseRecallStatusEvent({
    event: 'bot.done',
    data: { bot: { id: 'modern' }, data: { code: 'done', updated_at: '2026-08-12T11:00:00Z' } },
  });
  const legacy = parseRecallStatusEvent({
    event: 'bot.status_change',
    data: { bot_id: 'legacy', status: { code: 'done', created_at: '2026-08-12T12:00:00Z' } },
  });
  assert.deepEqual(modern, { bot_id: 'modern', code: 'done', updated_at: '2026-08-12T11:00:00.000Z' });
  assert.deepEqual(legacy, { bot_id: 'legacy', code: 'done', updated_at: '2026-08-12T12:00:00.000Z' });
});

test('keyed histories converge without overwriting durable rows', () => {
  const durable = [{ source_id: 'a', text: 'edited durable copy' }, { source_id: 'b', text: 'two' }];
  const current = [{ source_id: 'a', text: 'old live copy' }, { source_id: 'c', text: 'three' }];
  assert.deepEqual(mergeKeyedTranscriptHistories(durable, current), [
    durable[0], durable[1], current[1],
  ]);
  assert.equal(mergeKeyedTranscriptHistories([{ text: 'legacy' }], [{ text: 'other' }]), null);
});

test('authoritative Recall downloads replace partial Recall rows and preserve local activity', () => {
  const entries = [{ participant: { id: 1, name: 'Mallory' }, words: [
    { text: 'Project', start_timestamp: { relative: 1 }, end_timestamp: { relative: 1.4 } },
    { text: 'update', start_timestamp: { relative: 1.5 }, end_timestamp: { relative: 2 } },
  ] }];
  const authoritative = recallDownloadToUtterances(entries, {
    transcriptId: 'artifact-1', startedAt: '2026-08-12T12:00:00Z',
  });
  const local = [
    { source: 'recall', source_id: 'obsolete', text: 'partial' },
    { source: 'local', source_id: 'local:1', text: 'Nora answered', timestamp: '2026-08-12T12:00:03Z' },
  ];
  const merged = mergeAuthoritativeRecallTranscript(authoritative, local);
  assert.equal(merged.length, 2);
  assert.equal(merged[0].text, 'Project update');
  assert.equal(merged[1].text, 'Nora answered');
});
