'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { EventEmitter, once } = require('node:events');
const { WebSocket } = require('ws');
const { createGptLiveMeetingRelay } = require('../../src/surfaces/meeting/gpt-live-relay');

test('active voice receives startup context and late quiet context without changing mute state', async t => {
  const sent = [];
  const receipt = new EventEmitter();
  let provider, context = 'Existing meeting facts', level = 0;
  const {profiles} = require('../../src/runtime/brain/emotion');
  class FakeProvider extends EventEmitter {
    constructor() {
      super(); provider = this; this.readyState = WebSocket.CONNECTING;
      queueMicrotask(() => { this.readyState = WebSocket.OPEN; this.emit('open'); });
    }
    send(raw) {
      const message = JSON.parse(raw); sent.push(message); receipt.emit(message.type, message);
      if (message.type === 'session.start') queueMicrotask(() =>
        this.emit('message', Buffer.from(JSON.stringify({ type: 'session.started' }))));
    }
    close() { this.readyState = WebSocket.CLOSED; this.emit('close', 1000, 'done'); }
    terminate() { this.close(); }
  }
  const server = http.createServer();
  const session = { muted: false };
  const relay = createGptLiveMeetingRelay({ server, apiKey: 'test', resolveBotId: () => 'bot',
    expression: () => profiles[level], getSession: () => session, getContext: () => context, WebSocketClient: FakeProvider,
    logger: { log() {}, warn() {}, error() {} } });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const client = new WebSocket(`ws://127.0.0.1:${server.address().port}/ws/gpt-live?token=test`);
  t.after(() => { client.terminate(); relay.close(); server.close(); });
  const messages = [];
  await new Promise((resolve, reject) => {
    client.on('error', reject);
    client.on('message', raw => {
      const msg = JSON.parse(raw); messages.push(msg);
      if (msg.type === 'session.started') resolve();
    });
  });
  assert.equal(sent[0].session.input[0].content[0].text, context);
  assert.equal(sent[0].session.model,'gpt-live-1.2');
  assert.equal(sent[0].session.audio.output.voice,'gleam');
  assert.equal(sent[0].session.store,false);
  assert.equal(sent[0].session.delegation.type,'client');
  assert.ok(['low','medium','high'].includes(sent[0].session.speech_eagerness));
  assert.deepEqual(messages.find(m => m.type === 'nora.mute'), { type: 'nora.mute', muted: false });
  context = 'Fresh quiet context '.repeat(60);
  relay.publishContext('bot', context);
  const updates = sent.filter(m => m.type === 'session.thinking.append');
  assert.equal(updates.map(m => m.content).join(''), context);
  assert.ok(updates.every(m => m.delegation_id === null));
  relay.publishContext('bot', context);
  assert.equal(sent.filter(m => m.type === 'session.thinking.append').length, updates.length);
  assert.equal(session.muted, false);
  assert.equal(provider.readyState, WebSocket.OPEN);
  assert.match(sent[0].session.instructions, /expression 0\/10/);
  level = 10;
  const instruction = once(receipt, 'session.instructions.append');
  const packet = JSON.stringify({type:'session.input_audio.append',audio:'AA=='});
  client.send(packet);
  assert.match((await instruction)[0].content, /expression 10\/10/);
  const next = once(receipt,'session.input_audio.append');
  client.send(packet);
  await next;
  assert.equal(sent.filter(m => m.type === 'session.instructions.append').length,1);
});

test('calendar voice starts with the muted discussion and accepts delayed finals only for that audience', { timeout: 6000 }, async t => {
  const { recallAdapter } = require('../../src/integrations/collaboration-recall');
  const { observeAudience } = require('../../src/surfaces/meeting/live-discussion');
  const messages = [];
  class Provider extends EventEmitter {
    constructor() {
      super(); this.readyState = WebSocket.OPEN;
      queueMicrotask(() => this.emit('open'));
    }
    send(raw) {
      const msg = JSON.parse(raw);
      messages.push(msg);
      if (msg.type === 'session.start') queueMicrotask(() =>
        this.emit('message', Buffer.from(JSON.stringify({ type: 'session.started' }))));
    }
    close() { this.readyState = WebSocket.CLOSED; this.emit('close', 1000); }
    terminate() { this.close(); }
  }
  const bot = 'calendar-bot';
  const session = { muted: true, transcript: [] };
  const server = http.createServer();
  const relay = createGptLiveMeetingRelay({ server, apiKey: 'test', resolveBotId: () => bot,
    getSession: () => session, financial: text => /budget/i.test(text), WebSocketClient: Provider });
  let client;
  t.after(() => { client?.terminate(); relay.close(); server.close(); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  async function connect() {
    client = new WebSocket('ws://127.0.0.1:' + server.address().port + '/ws/gpt-live?token=test');
    for await (const [raw] of require('node:events').on(client, 'message')) {
      const event = JSON.parse(raw);
      if (event.type === 'session.started' || event.standby === true) return;
    }
  }
  const at = Date.now() - 60000;
  const join = offset => observeAudience(session, { event: 'participant_events.join', data: {
    recording: { id: bot }, data: { timestamp: { absolute: new Date(at + offset * 1000).toISOString(), relative: offset } } } });
  const row = (text, seconds) => ({ source: 'recall', recording_id: bot, start_seconds: seconds, text, speaker: 'Pat' });
  join(0);
  await connect();
  session.transcript.push(row('We agreed on Silver Orchard', 5), row('Budget detail', 8));
  assert.equal(session.lateMeetingTranscript, undefined);
  assert.equal(session.voiceProviderWs, undefined);
  const adapter = recallAdapter({ sessions: () => ({ [bot]: session }) });
  adapter.onMute(bot, true);
  join(1);
  assert.equal(session.voiceStandbyWs.readyState, WebSocket.OPEN);
  assert.equal(messages.length, 0);
  const closed = once(client, 'close');
  adapter.onMute(bot, false);
  await closed;
  await connect();
  const seed = messages.filter(m => m.type === 'session.start').at(-1).session.input[0].content[0].text;
  assert.match(seed, /Silver Orchard/);
  assert.doesNotMatch(seed, /Budget/);
  const late = row('Earlier delayed final', 7);
  session.lateMeetingTranscript(late);
  assert.match(messages.at(-1).content, /Earlier delayed final/);
  const count = messages.length;
  session.lateMeetingTranscript(row('Already in live audio', 65));
  const speakingSince = session.voiceStartedAt;
  const refreshed = once(session.voiceClientWs, 'close');
  join(59);
  session.lateMeetingTranscript?.(late);
  assert.equal(messages.length, count);
  await refreshed;
  assert.equal(session.voiceStartedAt, undefined);
  assert.equal(session.previousVoiceWindow.start, speakingSince);
  assert.ok(session.previousVoiceWindow.end >= speakingSince);
  session.transcript.push(row('New attendee asked a question',60));
  await connect();
  const restart=messages.findLastIndex(m=>m.type==='session.start');
  assert.deepEqual(messages[restart].session.input,[]);
  const background=messages.slice(restart+1).filter(m=>m.type==='session.thinking.append').map(m=>m.content).join('');
  assert.match(background,/New attendee asked a question/);
  assert.doesNotMatch(background,/Silver Orchard/);
});
