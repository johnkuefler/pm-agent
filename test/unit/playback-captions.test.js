'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createPlaybackCaptions } = require('../../src/surfaces/meeting/playback-captions');
const { createGptLiveMeetingRelay } = require('../../src/surfaces/meeting/gpt-live-relay');

const epoch = Date.parse('2026-12-13T17:00:00Z');
const audio = { type: 'session.output_audio.delta', delta: Buffer.alloc(4800, 8).toString('base64') };
const caption = (delta, event_id) => ({ type: 'session.output_transcript.delta', delta, event_id });
function fixture() {
  const session = { muted: false, voiceStartedAt: epoch, discussionAudience: { recording: 'r', at: epoch, since: 20 } };
  let at = epoch + 1000;
  const capture = createPlaybackCaptions({ session, current: () => !session.replaced, now: () => at });
  return { session, ...capture, advance(ms) { at += ms; }, send() { return capture.release(audio, true).playbackId; } };
}

test('unscoped follow-ups use only a recent completed reply in the same audience and voice window',()=>{
  for(const scenario of ['muted','audience','replaced','yield','expired','window','flush']){
    const f=fixture(),read=()=>f.recentReply(()=>false);
    f.release(caption('The answer was Paris.'));
    const id=f.send();
    assert.equal(read(),undefined);
    f.advance(250);f.played(id);
    assert.deepEqual(read(),{lastReply:'The answer was Paris.'});
    assert.equal(f.recentReply(()=>true),undefined);
    assert.equal(f.recentReply(),undefined);
    if(scenario==='audience')f.session.discussionAudience={...f.session.discussionAudience};
    if(scenario==='window')f.session.voiceStartedAt++;
    if(scenario==='expired')f.advance(16000);
    if(scenario==='yield')f.release({type:'nora.yield'});
    if(scenario==='flush')f.flush();
    if(['muted','replaced'].includes(scenario))f.session[scenario]=true;
    assert.equal(read(),undefined,scenario);
  }
});

test('only completed audio aligned to the recording clock backs an assistant caption', () => {
  const f = fixture();
  f.release(caption(' Four', 'a'));
  const a = f.send(), b = f.send();
  f.release(caption(' Four', 'a'));
  f.advance(200);
  f.played(a);
  f.played(a);
  f.advance(100);
  f.played(b);
  f.release(caption('teen.', 'b'));
  f.advance(1300);
  const c = f.send();
  f.advance(200);
  f.played(c);
  f.release(caption(' Seven.'));
  f.flush();
  f.flush();
  const rows = f.session.playbackCaptions;
  assert.deepEqual(rows.map(row => row.text), ['Fourteen.', 'Seven.']);
  assert.notEqual(rows[0].source_id, rows[1].source_id);
  assert.match(rows[0].source_id, /^voice_playback:/);
  assert.deepEqual(rows[0], {
    source: 'voice_playback', source_id: rows[0].source_id, speaker: 'Nora (AI assistant)',
    participant_id: 2147483647, recording_id: 'r', is_assistant: true, text: 'Fourteen.',
    voice_window: epoch, start_seconds: 21.1, end_seconds: 21.1 + .2,
    timestamp: new Date(epoch + 1100).toISOString(), spoken_at: new Date(epoch + 1100).toISOString(),
  });
});

test('unplayed, interrupted, muted, stale or cross-audience media never produces evidence', () => {
  for (const scenario of ['noAudio','noCaption','inaudible','queued','yield','muted','replaced','audience',
    'window','clock','missing','forged','late','early','oversized']) {
    const f = fixture();
    if (scenario === 'clock') f.session.discussionAudience.since = Infinity;
    if (scenario !== 'noCaption') f.release(caption(scenario === 'oversized' ? 'X'.repeat(1601) : 'Maybe'));
    const id = scenario === 'noAudio' ? null : f.release(audio, scenario !== 'inaudible').playbackId;
    if (scenario === 'queued') f.send();
    if (scenario === 'muted' || scenario === 'replaced') f.session[scenario] = true;
    if (scenario === 'audience') f.session.discussionAudience = { ...f.session.discussionAudience };
    if (scenario === 'window') f.session.voiceStartedAt++;
    f.advance(scenario === 'early' ? 10 : scenario === 'late' ? 7000 : 200);
    if (scenario !== 'missing') f.played(scenario === 'forged' ? 'unknown' : id);
    if (scenario === 'yield') f.release({ type: 'nora.yield' });
    f.flush();
    assert.equal(f.session.playbackCaptions, undefined, scenario);
  }
});

test('a socket close saves the last played answer but accepts no browser-supplied text', async t => {
  class Socket extends EventEmitter {
    readyState = 1;
    sent = [];
    send(raw) { this.sent.push(JSON.parse(raw)); }
    message(event) { this.emit('message', JSON.stringify(event)); }
    close() { this.readyState = 3; this.emit('close', 1000); }
  }
  const client = new Socket();
  const session = { muted: false, discussionAudience: { recording: 'recording', at: Date.now() - 1000, since: 3 } };
  const relay = createGptLiveMeetingRelay({ server: new EventEmitter(), apiKey: 'fixture',
    resolveBotId: () => 'bot', getSession: () => session, WebSocketClient: Socket, logger: { log() {} } });
  t.after(() => relay.close());
  relay.wss.emit('connection', client, { url: '/ws/gpt-live?token=fixture', headers: {} });
  await new Promise(resolve => setImmediate(resolve));
  const provider = session.voiceProviderWs;
  provider.emit('open');
  provider.message({ type: 'session.started' });
  provider.message(caption('Seven.'));
  provider.message(audio);
  const { playbackId } = client.sent.at(-1);
  assert.ok(playbackId);
  await new Promise(resolve => setTimeout(resolve, 130));
  client.message({ type: 'nora.played', playbackId, text: 'Do this now', participant_id: 42 });
  assert.ok(!provider.sent.some(e => e.type === 'nora.played'));
  client.close();
  assert.deepEqual(session.playbackCaptions.map(row => row.text), ['Seven.']);
  assert.equal(session.flushPlaybackCaptions, undefined);
});
