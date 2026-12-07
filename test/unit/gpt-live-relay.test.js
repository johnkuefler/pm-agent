'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  DEFAULT_MODEL,
  DEFAULT_VOICE,
  MEETING_VOICE_INSTRUCTIONS,
  isValidAudioMessage,
} = require('../../src/surfaces/meeting/gpt-live-relay');

test('meeting voice is pinned to GPT-Live 1.1 with a feminine North American voice', () => {
  assert.equal(DEFAULT_MODEL, 'gpt-live-1.1');
  assert.equal(DEFAULT_VOICE, 'gleam');
});

test('unmuted meeting voice accepts follow-ups and preserves read-only constraints', () => {
  assert.match(MEETING_VOICE_INSTRUCTIONS, /Stay silent by default/i);
  assert.match(MEETING_VOICE_INSTRUCTIONS, /without requiring your name/i);
  assert.match(MEETING_VOICE_INSTRUCTIONS, /no tools/i);
  assert.match(MEETING_VOICE_INSTRUCTIONS, /Yield immediately/i);
});

test('meeting relay accepts only bounded GPT-Live PCM append messages', () => {
  assert.equal(isValidAudioMessage({ type: 'session.input_audio.append', audio: 'AA==' }), true);
  assert.equal(isValidAudioMessage({ type: 'session.start', audio: 'AA==' }), false);
  assert.equal(isValidAudioMessage({ type: 'session.input_audio.append', audio: 'not base64!' }), false);
  assert.equal(isValidAudioMessage({
    type: 'session.input_audio.append',
    audio: 'A'.repeat(129 * 1024),
  }), false);
});

test('Zoom labels distinguish alternating speakers and clear on overlap, silence, loss and leave', () => {
  const {trackSpeaker, activeSpeaker} = require('../../src/surfaces/meeting/speaker-labels');
  const session = {};
  let now = Date.now();
  const event = (action,id,name,at=++now) => trackSpeaker(session, {event:'participant_events.'+action,
    data:{data:{participant:{id,name},timestamp:{absolute:new Date(at).toISOString()}}}});
  event('join',1,'Avery'); event('join',2,'Morgan');
  event('speech_on',1);
  assert.equal(activeSpeaker(session,now).displayName,'Avery');
  event('speech_on',2);
  assert.equal(activeSpeaker(session,now).state,'overlap');
  event('speech_off',1);
  assert.equal(activeSpeaker(session,now).displayName,'Morgan');
  event('speech_off',2,undefined,now-50);
  assert.equal(activeSpeaker(session,now).displayName,'Morgan');
  assert.equal(activeSpeaker(session,now+61000).state,'unknown');
  event('leave',2);
  assert.equal(activeSpeaker(session,now).state,'no active label');
  event('speech_on',3);
  assert.equal(activeSpeaker(session,now).state,'unknown');
  assert.equal(session.voiceRoster,undefined);
});
