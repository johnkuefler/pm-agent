'use strict';

// Run with playwright-core on NODE_PATH and Chromium installed. The page and audio code are real.
// The provider and microphone are controlled here so a stalled connection is reproducible.
const { chromium } = require('playwright-core');
const { createServer } = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const { once } = require('node:events');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
(async () => {
  const files = { '/voice-agent': 'meeting-avatar.html', '/assets/js/meeting-portrait.js': 'public/js/meeting-portrait.js',
    '/assets/nora-profile.png': 'public/nora-profile.png' };
  const server = createServer(async (req,res) => {
    if (!files[req.url]) { res.writeHead(404).end(); return; }
    res.setHeader('Content-Type', req.url.endsWith('.js') ? 'application/javascript' : req.url.endsWith('.png') ? 'image/png' : 'text/html');
    res.end(await fs.readFile(path.join(root, files[req.url])));
  });
  server.listen(0, '127.0.0.1'); await once(server,'listening');
  let browser;
  try {
    browser = await chromium.launch({ executablePath: process.env.NORA_CHROMIUM || undefined,
      args: ['--use-fake-ui-for-media-stream','--use-fake-device-for-media-stream','--autoplay-policy=no-user-gesture-required'] });
    const page = await browser.newPage();
    const errors = []; page.on('pageerror', e => errors.push(e.message));
    await page.addInitScript(() => {
      window.sockets = [];
      class Socket {
        static OPEN = 1;
        constructor() { this.readyState = 1; window.sockets.push(this); setTimeout(() => this.onopen?.(), 0); }
        send() {}
        close() { this.readyState = 3; this.onclose?.({ code:1000 }); }
        emit(data) { this.onmessage?.({ data: JSON.stringify(data) }); }
      }
      window.WebSocket = Socket;
    });
    await page.goto('http://127.0.0.1:' + server.address().port + '/voice-agent#token=fixture');
    await page.waitForFunction(() => document.querySelector('#status').textContent.includes('timed out'), { }, { timeout: 16000 });
    await page.locator('#retry').click();
    await page.evaluate(() => {
      const s = window.sockets.at(-1);
      s.emit({ type:'nora.session',portrait:true,animation:true });
      s.emit({ type:'nora.mute',muted:false }); s.emit({ type:'session.started' });
    });
    await page.waitForFunction(() => document.querySelector('#status').textContent.includes('Listening') &&
      document.querySelector('#status').textContent.includes('Static portrait'));
    await page.evaluate(() => {
      const bytes = new Uint8Array(12000); for (let i=0;i<bytes.length;i+=2) bytes[i+1]=16;
      window.sockets.at(-1).emit({ type:'session.output_audio.delta',delta:btoa(String.fromCharCode(...bytes)) });
    });
    await page.waitForFunction(() => document.querySelector('#avatar').classList.contains('speaking'));
    await page.evaluate(() => window.sockets.at(-1).emit({ type:'nora.mute', muted:true }));
    assert.match(await page.locator('#status').textContent(), /Voice muted/);
    assert.equal(await page.evaluate(() => playbackContext === null && analyser === null),true);
    assert.deepEqual(errors,[]);
    console.log('Passed: initialization timeout, manual retry, renderer failure with healthy voice, PCM playback, immediate mute.');
  } finally { await browser?.close(); server.close(); }
})().catch(e => { console.error(e.message); process.exitCode = 1; });
