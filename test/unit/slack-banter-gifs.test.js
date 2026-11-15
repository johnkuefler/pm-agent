'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { availableBanterGifs, getBanterGif } = require('../../src/surfaces/slack/banter-gifs');
const { postSlackMessageReceipt } = require('../../src/surfaces/slack/web-api');
const DAY = 24 * 60 * 60 * 1000;

test('GIF allowance is rolling, requires three text replies, and excludes the previous reaction', () => {
  const now = Date.parse('2026-11-15T21:00:00Z');
  assert.equal(availableBanterGifs({}, now).length, 4);
  assert.deepEqual(availableBanterGifs({ last_gif_at: now - DAY + 1, text_replies_since_gif: 10 }, now), []);
  assert.deepEqual(availableBanterGifs({ last_gif_at: now - DAY, text_replies_since_gif: 2 }, now), []);
  const choices = availableBanterGifs({ last_gif_at: now - DAY, text_replies_since_gif: 3, last_gif_id: 'typing' }, now);
  assert.equal(choices.length, 3);
  assert.ok(!choices.some(gif => gif.id === 'typing'));
  assert.equal(getBanterGif('__proto__'), null);
  assert.equal(getBanterGif('https://example.com/a.gif'), null);
});

test('GIF is one bot post with an image block, accessible fallback, and original thread', async () => {
  const posts = [], heads = [];
  const result = await postSlackMessageReceipt('CPMTEAM', 'My thought process right now.', 'thread.1', {
    gifId: 'typing', head: async (...args) => {
      heads.push(args); return { status: 200, headers: { 'content-type': 'image/gif' } };
    },
    post: async (...args) => { posts.push(args); return { data: { ok: true, ts: 'sent.1' } }; },
  });
  assert.equal(posts.length, 1);
  assert.equal(heads[0][0], getBanterGif('typing').url);
  assert.deepEqual(heads[0][1], { timeout: 2000, maxRedirects: 0 });
  assert.equal(heads[0][1].headers, undefined, 'never send bot credentials to media host');
  const payload = posts[0][1];
  assert.equal(payload.thread_ts, 'thread.1');
  assert.equal(payload.blocks.length, 1);
  assert.deepEqual(payload.blocks[0], { type: 'image', image_url: getBanterGif('typing').url,
    alt_text: getBanterGif('typing').alt });
  assert.match(payload.text, /My thought process right now/);
  assert.match(payload.text, /Kermit/);
  assert.equal(payload.unfurl_media, false);
  assert.equal(result.gif_id, 'typing');
  assert.equal(result.ok, true);
});

test('unavailable media falls back to text before sending, without a second message', async () => {
  for (const head of [async () => { throw new Error('timeout'); },
    async () => ({ status: 404, headers: { 'content-type': 'image/gif' } }),
    async () => ({ status: 200, headers: { 'content-type': 'text/html' } }),
    async () => ({ status: 302, headers: { 'content-type': 'image/gif' } })]) {
    const posts = [];
    const result = await postSlackMessageReceipt('CPMTEAM', 'Backup plan: words.', undefined, {
      gifId: 'cheers', head, post: async (url, payload) => {
        posts.push(payload); return { data: { ok: true, ts: 'sent.1' } };
      },
    });
    assert.deepEqual(posts, [{ channel: 'CPMTEAM', text: 'Backup plan: words.' }]);
    assert.equal(result.gif_id, undefined);
  }
});

test('unknown GIF identifiers never fetch arbitrary URLs; ambiguous posts never retry', async () => {
  let heads = 0, posts = 0;
  const result = await postSlackMessageReceipt('CPMTEAM', 'Words work too.', undefined, {
    gifId: 'https://private.example/a.gif', head: async () => { heads++; },
    post: async () => { posts++; throw new Error('timeout'); },
  });
  assert.equal(heads, 0);
  assert.equal(posts, 1);
  assert.equal(result.ok, false);
  assert.equal(result.retry_safe, false);
});
