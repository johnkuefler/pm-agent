'use strict';

// Paid, isolated provider check. Supply 24 kHz mono PCM16 WAV turns in speaking order.
// Both passes use the normal relay, same audio, voice and level. No meeting is created.
const fs = require('node:fs/promises');
const path = require('node:path');
const http = require('node:http');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { WebSocket } = require('ws');
const { createGptLiveMeetingRelay } = require('../src/surfaces/meeting/gpt-live-relay');
const { appraiseMeetingEvent } = require('../src/runtime/brain/meeting-appraisal');
const { profiles } = require('../src/runtime/brain/emotion');

function wav(pcm) {
  const h = Buffer.alloc(44);
  h.write('RIFF'); h.writeUInt32LE(pcm.length + 36, 4); h.write('WAVEfmt ', 8);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(24000, 24); h.writeUInt32LE(48000, 28); h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}
function mixTurn(input, reply, offsetMs) {
  const offset = Math.max(0, Math.round(offsetMs * 24)) * 2;
  const pcm = Buffer.alloc(Math.max(input.length, offset + reply.length));
  input.copy(pcm);
  for (let i = 0; i + 1 < reply.length; i += 2) {
    const sum = pcm.readInt16LE(offset + i) + reply.readInt16LE(i);
    pcm.writeInt16LE(Math.max(-32768, Math.min(32767, sum)), offset + i);
  }
  return pcm;
}
async function run(label, directory, turns, level = 4) {
  const server = http.createServer();
  const session = { muted: false, direct: true };
  const results = [], recording = [], openings = [], cues = new Map();
  // Undefined selects the deployed feature flag and the real classifier from the relay.
  const appraise = label === 'production' ? undefined : label === 'baseline' ? null : async input => {
    const result = await appraiseMeetingEvent(input);
    turn?.appraisals.push({ fragment: input.turn, ...result });
    return result;
  };
  class ObservedProvider extends WebSocket {
    send(raw, ...args) {
      const message = JSON.parse(raw);
      if (turn && message.type === 'session.instructions.append') {
        const cue = { content: message.content, at: Date.now(), acknowledged: false };
        turn.cues.push(cue);
        cues.set(message.event_id, cue);
      }
      return super.send(raw, ...args);
    }
  }
  const relay = createGptLiveMeetingRelay({ server, apiKey: process.env.OPENAI_API_KEY, appraise, WebSocketClient: ObservedProvider,
    expression: () => profiles[level], resolveBotId: () => 'listening-check', getSession: () => session,
    voiceAccess: async () => ({ mode: 'conversation', muted: false, valid: () => true,
      scopeNow: () => ({ revision: 'fixture' }), greet: async () => false, bridge: () => null }) });
  let ws, turn, audio, lastAudio, error;
  try {
    server.listen(0, '127.0.0.1'); await once(server, 'listening');
    ws = new WebSocket('ws://127.0.0.1:' + server.address().port + '/ws/gpt-live?token=fixture');
    let started = false;
    ws.on('message', raw => {
      const e = JSON.parse(raw);
      if (e.type !== 'error' && cues.has(e.client_event_id)) {
        const cue = cues.get(e.client_event_id);
        cue.acknowledged = e.type;
        cue.acknowledgedAt = Date.now();
      }
      if (e.type === 'session.started') {
        started = true;
        const expected = level === 0 ? 'matter-of-fact operations briefing' : 'Choose the delivery of your first words';
        if (label !== 'baseline' && !e.session?.instructions?.includes(expected)) {
          error = 'Opening delivery missing from accepted provider session';
        }
      }
      if (e.type === 'error') error = e.error?.code || 'provider error';
      if (!turn) return;
      if (e.type === 'session.input_transcript.delta') turn.heard += e.delta;
      if (e.type === 'session.output_transcript.delta') turn.reply += e.delta;
      if (e.type === 'session.output_audio.delta') {
        const pcm = Buffer.from(e.delta, 'base64');
        let energy = 0;
        for (let i = 0; i + 1 < pcm.length; i += 2) energy += pcm.readInt16LE(i) ** 2;
        if (Math.sqrt(energy / (pcm.length / 2)) > 150) {
          lastAudio = Date.now();
          turn.firstAudioAt ||= lastAudio;
        }
        if (lastAudio) audio.push(pcm);
      }
    });
    const startupDeadline = Date.now() + 12000;
    while (!started && !error && Date.now() < startupDeadline) await delay(50);
    if (!started) throw new Error(error || 'Voice startup timed out');
    for (const pcm of turns) {
      turn = { heard: '', reply: '', appraisals: [], cues: [] };
      results.push(turn);
      audio = []; lastAudio = 0;
      const turnStarted = Date.now();
      let speechEnd, lastVoicedAt;
      for (let pos = 0; pos < pcm.length + 48000 * 24; pos += 4800) {
        if (error || ws.readyState !== WebSocket.OPEN) throw new Error(error || 'Voice connection closed');
        const packet = pos < pcm.length ? pcm.subarray(pos, pos + 4800) : Buffer.alloc(4800);
        if (pos < pcm.length) {
          for (let i = packet.length - 2; i >= 0; i -= 2) {
            if (Math.abs(packet.readInt16LE(i)) <= 500) continue;
            lastVoicedAt = Date.now() + i / 48;
            break;
          }
        }
        ws.send(JSON.stringify({ type: 'session.input_audio.append', audio: packet.toString('base64') }));
        if (pos >= pcm.length) speechEnd ||= Date.now();
        if (speechEnd && lastAudio >= speechEnd && Date.now() - lastAudio > 1400 && Date.now() - speechEnd > 4300) break;
        await delay(100);
      }
      if (!audio.length || !turn.reply.trim()) throw new Error('Missing spoken reply to turn ' + results.length);
      turn.firstAudioAfterInputMs = turn.firstAudioAt - speechEnd;
      if (lastVoicedAt) turn.firstAudioAfterVoiceMs = Math.round(turn.firstAudioAt - lastVoicedAt);
      const spoken = Buffer.concat(audio);
      recording.push(mixTurn(pcm, spoken, turn.firstAudioAt - turnStarted), Buffer.alloc(24000));
      openings.push(spoken.subarray(0, 4 * 48000), Buffer.alloc(24000));
      for (const cue of turn.cues) {
        cue.msRelativeToFirstAudio = cue.at - turn.firstAudioAt;
        if (cue.acknowledgedAt) cue.ackRelativeToFirstAudioMs = cue.acknowledgedAt - turn.firstAudioAt;
        delete cue.at;
      }
      delete turn.firstAudioAt;
      turn = null;
    }
    await fs.writeFile(path.join(directory, label + '.wav'), wav(Buffer.concat(recording)));
    await fs.writeFile(path.join(directory, label + '-openings.wav'), wav(Buffer.concat(openings)));
    await fs.writeFile(path.join(directory, label + '.json'), JSON.stringify(results, null, 2));
  } finally { ws?.terminate(); relay.close(); server.close(); }
}
async function main() {
  const deployed = process.argv[2] === '--deployed';
  const [directory, ...files] = process.argv.slice(deployed ? 3 : 2);
  if (!process.env.OPENAI_API_KEY || !files.length) throw new Error('Supply OPENAI_API_KEY, an output directory, and WAV inputs.');
  const turns = await Promise.all(files.map(async file => {
    const data = await fs.readFile(file), at = data.indexOf('data', 12);
    if (at < 0 || data.readUInt32LE(24) !== 24000 || data.readUInt16LE(20) !== 1
        || data.readUInt16LE(22) !== 1 || data.readUInt16LE(34) !== 16) throw new Error('Unsupported WAV input');
    return data.subarray(at + 8, at + 8 + data.readUInt32LE(at + 4));
  }));
  await fs.mkdir(directory, { recursive: true });
  if (deployed) {
    const response = await fetch('http://127.0.0.1:' + Number(process.env.PORT) + '/admin/brain/emotion',
      { headers: { authorization: 'Bearer ' + process.env.NORA_API_KEY } });
    if (!response.ok) throw new Error('Cannot verify deployed emotion level');
    const { level } = await response.json();
    if (!profiles[level]) throw new Error('Invalid production expression level');
    console.log('Testing deployed opening delivery at level', level);
    return run('production', directory, turns, level);
  }
  for (const label of ['baseline', 'appraisal']) await run(label, directory, turns);
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
