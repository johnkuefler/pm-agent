'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { verifySlackRequest } = require('../../src/runtime/source-attestation');
const { meetingDm, meetingDmScope } = require('../../src/surfaces/slack/meeting-dm');

test('a signed meeting-only DM can join with no source grants and unrelated DMs keep their normal routing', async t => {
  const previous = process.env.NORA_MEETING_DM_ACTORS;
  process.env.NORA_MEETING_DM_ACTORS = 'T1:U1';
  t.after(() => { if (previous == null) delete process.env.NORA_MEETING_DM_ACTORS; else process.env.NORA_MEETING_DM_ACTORS = previous; });
  const body = { type: 'event_callback', team_id: 'T1', event_id: 'Ev123',
    event: { type: 'message', channel: 'D1', channel_type: 'im', user: 'U1', ts: '1783960200.001',
      text: 'join this call: <https://zoom.us/j/12345678901?pwd=demo>' } };
  const rawBody = Buffer.from(JSON.stringify(body)), timestamp = '1783960200', signingSecret = 'local-test-secret';
  const signature = 'v0=' + crypto.createHmac('sha256', signingSecret).update('v0:' + timestamp + ':').update(rawBody).digest('hex');
  const { attestation } = verifySlackRequest({ body, rawBody, timestamp, signingSecret, signature, now: new Date(Number(timestamp)*1000) });
  const calls = [];
  const cmd = (...args) => calls.push(args);
  t.mock.method(global,'fetch',async()=>({ok:true,json:async()=>({choices:[{finish_reason:'stop',message:{content:'{"intent":"participate"}'}}]})}));
  await require('../helpers/appraised')(body.event,'join_now');
  assert.equal(await meetingDm(body, null, cmd), true);
  assert.equal(calls.length, 0);
  assert.equal(await meetingDm(body, attestation, cmd), true);
  assert.equal(calls.length, 1);
  const [origin, , intent] = calls[0];
  assert.equal(origin.meetingOnly, true);
  assert.deepEqual(meetingDmScope(origin).resources, []);
  assert.equal(intent.mode, 'conversation');
  for (const patch of [{ text: 'Hello' }, { user: 'U2' }, { channel_type: 'channel' }, { bot_id: 'B1' }]) {
    assert.equal(await meetingDm({ ...body, event: { ...body.event, ...patch } }, null, cmd), false);
  }
  assert.equal(calls.length, 1);
});
