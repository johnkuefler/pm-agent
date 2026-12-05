'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { authorizedZoomAppLink } = require('../../src/surfaces/slack/zoom-app');
const { verifySlackRequest } = require('../../src/runtime/source-attestation');

const binding = 'T1:A1:B1:D1';
function message(overrides = {}) {
  const body = { team_id: 'T1', event_id: 'Ev1', event: { type: 'message', channel_type: 'im',
    channel: 'D1', ts: '1000.1', app_id: 'A1', bot_id: 'B1', text: 'Zoom',
    attachments: [{ title_link: 'https://us02.zoom.us/j/12345678901?pwd=guest&zak=privileged' }], ...overrides } };
  const rawBody = Buffer.from(JSON.stringify(body));
  const hmac = crypto.createHmac('sha256', 'fixture').update('v0:1000:').update(rawBody);
  const { attestation } = verifySlackRequest({ body, rawBody, timestamp: '1000',
    signature: 'v0=' + hmac.digest('hex'), signingSecret: 'fixture', now: new Date(1000000) });
  return { body, attestation };
}

test('a signed Zoom app post in an approved DM yields only the participant link', () => {
  const { body, attestation } = message();
  assert.equal(authorizedZoomAppLink(body, attestation, binding), 'https://us02.zoom.us/j/12345678901?pwd=guest');
  assert.equal(authorizedZoomAppLink(body, null, binding), null);
  assert.equal(authorizedZoomAppLink(body, attestation, ''), null);
  body.event.attachments[0].title_link = 'https://zoom.us/j/98765432101';
  assert.equal(authorizedZoomAppLink(body, attestation, binding), null);
});

test('other apps, channels, workspaces, host links and plain human posts cannot trigger auto-join', () => {
  for (const overrides of [{ app_id: 'A2' }, { bot_id: 'B2' }, { channel: 'D2' },
    { channel_type: 'channel' }, { channel_type: 'mpim' }, { bot_id: null },
    { attachments: [{ title_link: 'https://zoom.us/s/12345678901?zak=private' }] },
    { attachments: [{ title_link: 'https://zoom.us.example.com/j/12345678901' }] }]) {
    const { body, attestation } = message(overrides);
    assert.equal(authorizedZoomAppLink(body, attestation, binding), null);
  }
  const { body, attestation } = message();
  assert.equal(authorizedZoomAppLink(body, attestation, 'T2:A1:B1:D1'), null);
});
