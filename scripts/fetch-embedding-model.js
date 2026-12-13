'use strict';

// Apache-2.0 ONNX conversion of sentence-transformers/all-MiniLM-L6-v2.
// Only the build fetches public artifacts. The running service verifies the
// same bytes locally and never uploads a query or document for embedding.
const fs = require('node:fs/promises');
const path = require('node:path');
const {createHash} = require('node:crypto');
const revision = '751bff37182d3f1213fa05d7196b954e230abad9';
const assets = {
  'tokenizer_config.json': '9261e7d79b44c8195c1cada2b453e55b00aeb81e907a6664974b4d7776172ab3',
  'tokenizer.json': 'da0e79933b9ed51798a3ae27893d3c5fa4a201126cef75586296df9b4d2c62a0',
  'onnx/model_quantized.onnx': 'afdb6f1a0e45b715d0bb9b11772f032c399babd23bfc31fed1c170afc848bdb1',
};
const directory = path.join(__dirname, '..', 'embedding-model');
function verify(name, bytes) {
  if (createHash('sha256').update(bytes).digest('hex') !== assets[name]) throw new Error('MiniLM asset failed integrity verification');
  return bytes;
}
async function readAsset(name) {
  if (!Object.hasOwn(assets, name)) throw new Error('Unknown MiniLM asset');
  return verify(name, await fs.readFile(path.join(directory, name)));
}
async function fetchAsset(name) {
  try { await readAsset(name); return; } catch {}
  const url = 'https://huggingface.co/Xenova/all-MiniLM-L6-v2/resolve/' + revision + '/' + name;
  for (let i = 0; i < 3; i++) {
    try {
      const response = await fetch(url, {signal: AbortSignal.timeout(35000)});
      if (!response.ok) throw new Error('Model download failed');
      const bytes = verify(name, Buffer.from(await response.arrayBuffer()));
      const location = path.join(directory, name);
      await fs.mkdir(path.dirname(location), {recursive:true});
      await fs.writeFile(location, bytes);
      return;
    } catch (err) {
      if (i === 2) throw err;
      await new Promise(resolve => setTimeout(resolve, 1000 * (i+1)));
    }
  }
}
module.exports = {readAsset, revision};
if (require.main === module) Promise.all(Object.keys(assets).map(fetchAsset)).then(async () => {
  // Fail the build before replacing a running deployment if the CPU backend
  // or a model file is missing on this platform.
  const {embed, dimensions} = require('../src/runtime/brain/embedding');
  const [sample] = await embed(['Check the local encoder.']);
  if (sample.length !== dimensions) throw new Error('Unexpected embedding width');
  console.log('Local MiniLM CPU model verified.');
});
