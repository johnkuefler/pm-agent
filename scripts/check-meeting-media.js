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
    '/assets/nora-profile.png': 'public/nora-profile.png',
    '/assets/approved-avatar/renderer.js': 'public/approved-avatar/renderer.js',
    '/assets/approved-avatar/portrait.webp': 'public/approved-avatar/portrait.webp',
    '/assets/approved-avatar/nora.glb': 'public/approved-avatar/nora.glb' };
  const server = createServer(async (req,res) => {
    const pathname = new URL(req.url, 'http://localhost').pathname;
    if (!files[pathname]) { res.writeHead(404).end(); return; }
    const mime = { '.js':'application/javascript', '.png':'image/png', '.webp':'image/webp', '.glb':'model/gltf-binary' };
    res.setHeader('Content-Type', mime[path.extname(pathname)] || 'text/html');
    res.end(await fs.readFile(path.join(root, files[pathname])));
  });
  server.listen(0, '127.0.0.1'); await once(server,'listening');
  let browser;
  try {
    browser = await chromium.launch({ executablePath: process.env.NORA_CHROMIUM || undefined,
      args: ['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--autoplay-policy=no-user-gesture-required'] });
    const page = await browser.newPage({ viewport:{ width:900, height:900 }, reducedMotion:'reduce' });
    await page.route('**/nora.glb*', route => route.abort());
    const errors = []; page.on('pageerror', e => errors.push(e.message));
    await page.addInitScript(() => {
      window.sockets = [];
      window.played = [];
      // Observe the actual morph weights submitted to the GPU. Reduced motion disables blinking
      // and idle rotation, so any positive weight must come from the rendered speech.
      const proto = WebGLRenderingContext.prototype;
      const uniforms = new WeakMap();
      const locate = proto.getUniformLocation, send = proto.uniform1f, clear = proto.clear;
      proto.getUniformLocation = function(program,name) {
        const location = locate.call(this,program,name);
        if (location) uniforms.set(location,name);
        return location;
      };
      proto.clear = function(mask) { window.frameWeight=0; return clear.call(this,mask); };
      proto.uniform1f = function(location,value) {
        if (uniforms.get(location)==='jawWeight') window.frameWeight = Math.max(window.frameWeight,value);
        return send.call(this,location,value);
      };
      navigator.mediaDevices.getUserMedia = async () => {
        const ctx = new AudioContext(), tone = ctx.createOscillator(), gain = ctx.createGain();
        window.micGain = gain;
        gain.gain.value = 0;
        const out = ctx.createMediaStreamDestination();
        tone.connect(gain).connect(out); tone.start(); await ctx.resume();
        return out.stream;
      };
      window.speak = playbackId => {
        const pcm = new Int16Array(24000);
        for (let i=0; i<pcm.length; i++) pcm[i] = Math.round(6600*Math.sin(2*Math.PI*220*i/24000));
        const bytes = new Uint8Array(pcm.buffer);
        window.sockets.at(-1).emit({ type:'session.output_audio.delta', playbackId, delta:btoa(String.fromCharCode(...bytes)) });
      };
      class Socket {
        static OPEN = 1;
        constructor() { this.readyState = 1; window.sockets.push(this); setTimeout(() => this.onopen?.(), 0); }
        send(raw) {
          const event = JSON.parse(raw);
          if (event.type === 'nora.played') window.played.push(event.playbackId);
        }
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
    // A delayed second 80 ms packet should still start exactly where the first ended.
    const gap = await page.evaluate(async () => {
      const starts = [];
      const original = AudioBufferSourceNode.prototype.start;
      AudioBufferSourceNode.prototype.start = function(at) {
        starts.push(at);
        return original.call(this, at);
      };
      try {
        const packet = btoa(String.fromCharCode(...new Uint8Array(3840)));
        playAudio(packet);
        await new Promise(resolve => setTimeout(resolve, 115));
        playAudio(packet);
        return starts[1] - starts[0] - 0.08;
      } finally {
        AudioBufferSourceNode.prototype.start = original;
        stopPlayback();
      }
    });
    assert.ok(Math.abs(gap) < 0.001, 'late voice packet introduced a gap');
    // Confirm every played packet, including the ones superseded as lastSource.
    await page.evaluate(() => {
      const delta = btoa(String.fromCharCode(...new Uint8Array(new Int16Array(960).fill(1300).buffer)));
      for (const playbackId of ['first','second','third'])
        window.sockets.at(-1).emit({ type:'session.output_audio.delta', playbackId, delta });
      if (window.played.length) throw Error('Acknowledged queued audio');
    });
    await page.waitForFunction(() => window.played.length === 3, null, { timeout:2500 });
    assert.deepEqual(await page.evaluate(() => window.played), ['first','second','third']);
    await page.evaluate(() => {
      const bytes = new Uint8Array(12000); for (let i=0;i<bytes.length;i+=2) bytes[i+1]=16;
      window.sockets.at(-1).emit({ type:'session.output_audio.delta', playbackId:'muted', delta:btoa(String.fromCharCode(...bytes)) });
    });
    await page.waitForFunction(() => document.querySelector('#avatar').classList.contains('speaking'));
    await page.evaluate(() => window.sockets.at(-1).emit({ type:'nora.mute', muted:true }));
    assert.match(await page.locator('#status').textContent(), /Voice muted/);
    assert.equal(await page.evaluate(() => playbackContext === null && analyser === null),true);
    await page.unroute('**/nora.glb*');
    await page.evaluate(() => {
      const s = window.sockets.at(-1);
      s.emit({ type:'nora.session', portrait:true, animation:true });
      s.emit({ type:'nora.mute', muted:false });
    });
    await page.waitForFunction(() => window.frameWeight === 0 && !document.querySelector('#status').textContent.includes('Static portrait'));
    if (process.env.NORA_AVATAR_PREVIEW_PNG) await page.locator('#avatar').screenshot({ path:process.env.NORA_AVATAR_PREVIEW_PNG });
    // Test known PCM windows on the audio clock, independent of the GPU frame rate.
    // Loud samples in the newest 100 ms must not move the mouth yet.
    const weights = await page.evaluate(() => {
      const results = [];
      for (const sampleRate of [24000, 48000]) {
        for (const age of [0, .125, .250]) {
          portrait.measure({
            context: { sampleRate },
            getFloatTimeDomainData(samples) {
              const end = samples.length - Math.round(sampleRate * age);
              samples.fill(.2, end - 2048, end);
            },
          });
          portrait.setState('speaking');
          results.push(window.frameWeight);
          portrait.silence();
        }
      }
      voiceStatus();
      return results;
    });
    assert.deepEqual(weights, [0, 1, 0, 0, 1, 0]);
    // A short final syllable must still animate after its audio source ends.
    await page.evaluate(() => {
      const pulse = new Int16Array(1440).fill(9000);
      playAudio(btoa(String.fromCharCode(...new Uint8Array(pulse.buffer))));
    });
    await page.waitForFunction(() => playbackContext.currentTime >= playbackEnd && window.frameWeight > .2, null, { timeout:2500 });
    await page.waitForFunction(() => window.frameWeight === 0 && document.querySelector('#status').textContent === 'Listening');
    await page.evaluate(() => window.speak('interrupted'));
    await page.waitForFunction(() => window.frameWeight > .2);
    await page.evaluate(() => window.sockets.at(-1).emit({ type:'nora.yield' }));
    await page.waitForFunction(() => playbackContext === null && window.frameWeight === 0, null, { timeout:2500 });
    await page.evaluate(() => { window.micGain.gain.value=0; });
    await page.waitForTimeout(300);
    await page.evaluate(() => window.speak('cancelled'));
    await page.waitForFunction(() => window.frameWeight > .2);
    assert.equal(await page.evaluate(() => {
      window.sockets.at(-1).emit({ type:'nora.mute', muted:true });
      return window.frameWeight === 0 && playbackContext === null;
    }),true);
    await page.evaluate(() => document.querySelector('.nora-model').getContext('webgl').getExtension('WEBGL_lose_context').loseContext());
    await page.waitForFunction(() => !document.querySelector('canvas') && document.querySelector('#status').textContent.includes('Static portrait'));
    assert.deepEqual(errors,[]);
    assert.deepEqual(await page.evaluate(() => window.played), ['first','second','third']);
    console.log('Passed: timeout/retry, static fallback, 3D model load, lip timing, final syllable, playback-driven jaw, interruption, synchronous mute and WebGL context loss.');
  } finally { await browser?.close(); server.close(); }
})().catch(e => { console.error(e.message); process.exitCode = 1; });
