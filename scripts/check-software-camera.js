'use strict';

// Exercise the camera page with WebGL disabled, a silent microphone, and deterministic
// 24 kHz PCM on its websocket. The relay is intercepted in this browser only.
const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');

async function run() {
  let server;
  const browser = await chromium.launch({ executablePath: process.env.NORA_CHROMIUM,
    args: ['--disable-webgl', '--autoplay-policy=no-user-gesture-required', '--use-fake-device-for-media-stream'] });
  try {
    let address = process.argv[2];
    if (!address) {
      const express = require('express'), path = require('node:path'), app = express();
      app.use('/assets', express.static(path.resolve('public')));
      app.get('/voice-agent', (_req, res) => res.sendFile('meeting-avatar.html', { root: path.resolve('.') }));
      server = app.listen(0, '127.0.0.1');
      await new Promise(resolve => server.once('listening', resolve));
      address = 'http://127.0.0.1:' + server.address().port + '/voice-agent';
    }
    const target = new URL(address);
    target.hash = 'token=renderer-check';
    const page = await browser.newPage({ reducedMotion: 'reduce', permissions: ['microphone'] });
    // An oscillator used as a microphone would trigger the camera's real barge-in handling.
    await page.addInitScript(() => {
      navigator.mediaDevices.getUserMedia = async () => {
        const context = new AudioContext();
        return context.createMediaStreamDestination().stream;
      };
    });
    let relay, renderer;
    await page.routeWebSocket('**/ws/gpt-live?*', socket => {
      relay = socket;
      socket.onMessage(raw => {
        const event = JSON.parse(raw);
        if (event.type === 'nora.avatar.ready') renderer = event.renderer;
      });
      socket.send(JSON.stringify({ type: 'nora.session', portrait: true, animation: true }));
      socket.send(JSON.stringify({ type: 'nora.mute', muted: false }));
      socket.send(JSON.stringify({ type: 'session.started' }));
    });
    await page.goto(target.href);
    await page.waitForFunction(() => document.querySelector('#status').textContent === 'Listening' &&
      document.querySelector('canvas.nora-model')?.width === 720);
    assert.equal(renderer, 'software-3d');
    const tile = page.locator('#avatar');
    // Compare the rendered canvas alone, excluding the speaking/muted tile styles.
    const canvas = tile.locator('canvas');
    await page.addStyleTag({ content: '#avatar { transform:none !important; transition:none !important; box-shadow:none !important; }' });
    const preview = process.env.NORA_ZOOM_PREVIEW;
    if (preview) await page.screenshot({ path: preview + '-listening.png' });
    const closed = await canvas.screenshot();
    const pcm = Buffer.alloc(24000 * 2 * 4);
    for (let i = 0; i < pcm.length / 2; i++) pcm.writeInt16LE(Math.round(9700*Math.sin(i*220*2*Math.PI/24000)), i*2);
    relay.send(JSON.stringify({ type: 'session.output_audio.delta', delta: pcm.toString('base64') }));
    await page.waitForFunction(() => document.querySelector('#status').textContent === 'Speaking');
    await page.waitForTimeout(200);
    // Keep tile geometry fixed so only mesh pixels contribute to this comparison.
    const open = await canvas.screenshot();
    if (preview) await page.screenshot({ path: preview + '-speaking.png' });
    relay.send(JSON.stringify({ type: 'nora.mute', muted: true }));
    await page.waitForFunction(() => document.querySelector('#status').textContent.includes('Voice muted'));
    await page.waitForTimeout(160);
    const muted = await canvas.screenshot();
    if (preview) await page.screenshot({ path: preview + '-muted.png' });
    assert.notDeepEqual(open, muted);
    assert.deepEqual(muted, closed);
    console.log('Software 3D initialized, playback changed the rendered mesh, and mute restored the closed pose.');
  } finally { await browser.close(); server?.close(); }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
