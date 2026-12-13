'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createVoiceFloor } = require('../../src/surfaces/meeting/voice-floor');

function packet(value, ms = 20) {
  const pcm = Buffer.alloc(ms * 48);
  for (let i = 0; i < pcm.length; i += 2) pcm.writeInt16LE(value, i);
  return pcm.toString('base64');
}

test('speech cues adjust the pause on the audio clock and late cues cannot reopen a turn', () => {
  for (const [text, pause, detail] of [['What time?', 820], ['Let me think.', 3500,'thinking'], ['and then', 2200,'unfinished'],
    ['Two things. First, the copy.', 2200,'unfinished'], ['um', 2200,'unfinished'], ['the launch is approved', 1080]]) {
    const sent = [];
    const floor = createVoiceFloor({ current: () => true, appraisal:()=>({detail}), send: e => sent.push(e.delta) });
    const caption = { type:'session.output_transcript.delta', delta:'answer' };
    floor.input(packet(800));
    floor.hear(text.slice(0,3));
    floor.hear(text.slice(3));
    floor.output(caption);
    floor.input(packet(0,pause-20));
    assert.deepEqual(sent, [], text);
    floor.input(packet(0));
    floor.hear('Hold on');
    floor.output(caption);
    assert.deepEqual(sent, ['answer','answer']);
  }
});

test('only a tentative closing extends the normal pause, never a question, and the hold is bounded',()=>{
  for(const [text,checking,ms] of [['question?',true,820],['another turn',false,1080],['closing',true,2040]]) {
    const sent=[],phases=[];
    const floor=createVoiceFloor({current:()=>true,send:e=>sent.push(e),pause:final=>phases.push(final),checkingClose:()=>checking});
    floor.input(packet(900));floor.hear(text);
    floor.output({type:'session.output_transcript.delta',delta:'answer'});
    floor.input(packet(0,ms-20));
    assert.deepEqual(sent,[]);
    floor.input(packet(0));assert.equal(sent.length,1);
    assert.deepEqual(phases,ms<900?[false]:[false,true]);
  }
});

test('a caller resuming after a thinking pause invalidates the tentative opening', () => {
  const sent = [];
  let detail='thinking';
  const floor = createVoiceFloor({current:()=>true, appraisal:()=>({detail}),send:e=>sent.push(e)});
  floor.input(packet(800));
  floor.hear('Let me think');
  floor.input(packet(0,1200));
  floor.output({type:'session.output_audio.delta',delta:packet(700)});
  floor.input(packet(0,300));
  floor.input(packet(800,400));
  detail='ordinary';
  floor.hear(' actually, Friday?');
  floor.input(packet(0,1200));
  assert.deepEqual(sent, []);
  assert.equal(floor.stats.extendedPauses,1);
  assert.equal(floor.stats.turns,1);
});

test('playback waits for measured quiet, discards an interrupted opening, and releases the next sentence intact', () => {
  let now = 0, turns = 0, valid = true;
  const sent = [];
  const floor = createVoiceFloor({ current: () => valid, now: () => now,
    endTurn: () => { turns++; }, send: e => sent.push(e) });
  const output = (value, end_ms) => ({ type:'session.output_audio.delta', delta:packet(value), end_ms });
  floor.input(packet(900));
  floor.output(output(750,20));
  now += 3000; // a stalled network has delivered no evidence of a pause
  floor.input(packet(0,500));
  assert.deepEqual(sent,[]);
  floor.input(packet(900));
  floor.output(output(0,40));
  const first = output(700,60), second = output(800,80);
  floor.input(packet(0,600)); floor.output(first);
  floor.input(packet(0,480)); floor.output(second);
  assert.deepEqual(sent,[first,second]);
  assert.equal(turns,1);
  floor.input(packet(900));
  assert.equal(sent.at(-1), second);
  floor.input(packet(0));
  for (let i = 0; i < 4; i++) floor.input(packet(900));
  assert.equal(sent.at(-1), second);
  floor.input(packet(900));
  assert.equal(sent.at(-1).type,'nora.yield');
  const count = sent.length;
  floor.output(output(900,100)); valid = false;
  floor.input(packet(0,1500));
  assert.equal(sent.length,count);
});

test('a complete reply that starts during the final pause is buffered intact', () => {
  const sent = [];
  const floor = createVoiceFloor({ current: () => true, send: event => sent.push(event),
    endTurn: withheld => { assert.equal(withheld, false); } });
  floor.input(packet(1000));
  floor.input(packet(0, 400));
  const first = { type: 'session.output_audio.delta', delta: packet(600) };
  const caption = { type: 'session.output_transcript.delta', delta: 'Hold the release.' };
  floor.output(first);
  floor.output(caption);
  assert.deepEqual(sent, []);
  floor.input(packet(0, 680));
  assert.deepEqual(sent, [first, caption]);
});

test('a superseded phrase stays silent through handoff until a new acoustic onset', () => {
  let restart;
  const sent = [];
  const floor = createVoiceFloor({ current: () => true, send: event => sent.push(event),
    endTurn: withheld => { restart = withheld; } });
  const audio = value => ({ type: 'session.output_audio.delta', delta: packet(value) });
  floor.input(packet(1000));
  floor.output(audio(600));
  floor.input(packet(1000, 400));
  floor.output(audio(700));
  floor.input(packet(0, 1100));
  assert.equal(restart, true);
  floor.output(audio(750));
  floor.output({ type: 'session.output_audio.delta', delta: packet(0, 180) });
  floor.output(audio(900));
  assert.deepEqual(sent.filter(event => event.delta !== packet(0, 180)), [audio(900)]);
});

test('mute, session replacement and constant background noise cannot release stale or indefinitely held audio', () => {
  const sent = [];
  const floor = createVoiceFloor({ current: () => true, send: e => sent.push(e) });
  floor.input(packet(900));
  floor.output({ type:'session.output_transcript.delta', delta:'obsolete' });
  floor.reset();
  for (let i=0; i<160; i++) floor.input(packet(550));
  floor.output({ type:'session.output_transcript.delta', delta:'fresh' });
  assert.deepEqual(sent.map(e=>e.delta),['fresh']);
});
