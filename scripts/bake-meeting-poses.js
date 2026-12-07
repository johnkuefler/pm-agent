'use strict';

// Bake mouth poses from the same mesh for camera hosts where WebGL is disabled.
const { chromium } = require('playwright-core');
const express = require('express');
const fs = require('node:fs');
const path = require('node:path');
async function run() {
  const app = express();
  app.use('/assets', express.static(path.resolve('public')));
  app.get('/', (_req, res) => res.send('<div id="stage" style="width:448px;height:448px"></div>'));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  let browser;
  try {
    browser = await chromium.launch({ executablePath: process.env.NORA_CHROMIUM,
      args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
    const page = await browser.newPage({ reducedMotion: 'reduce' });
    await page.goto('http://127.0.0.1:' + server.address().port);
    await page.addStyleTag({ content: '.nora-model { display:block; width:448px; height:448px }' });
    const result = await page.evaluate(async () => {
      const { createRenderer } = await import('/assets/approved-avatar/renderer.js');
      const renderer = await createRenderer(document.querySelector('#stage'));
      const source = document.querySelector('#stage canvas');
      const sheet = document.createElement('canvas');
      sheet.width = 6 * 448;
      sheet.height = 448;
      const ctx = sheet.getContext('2d');
      for (let i = 0; i < 6; i++) {
        renderer.setLevel(i / 5 / 1.55);
        renderer.setState('speaking');
        ctx.drawImage(source, i * 448, 0, 448, 448);
      }
      renderer.dispose();
      const portrait = document.createElement('canvas');
      portrait.width = portrait.height = 448;
      const portraitCtx = portrait.getContext('2d');
      portraitCtx.fillStyle = '#5465a8';
      portraitCtx.fillRect(0, 0, 448, 448);
      portraitCtx.drawImage(sheet, 0, 0, 448, 448, 0, 0, 448, 448);
      return { poses: sheet.toDataURL('image/webp', .92), portrait: portrait.toDataURL('image/webp', .92) };
    });
    for (const [name, data] of Object.entries(result)) {
      fs.writeFileSync(path.resolve('public/approved-avatar', name + '.webp'), Buffer.from(data.split(',')[1], 'base64'));
    }
  } finally { await browser?.close(); server.close(); }
}
run().catch(error => { console.error(error); process.exitCode = 1; });

