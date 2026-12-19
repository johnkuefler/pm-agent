'use strict';

const {Worker, parentPort, workerData} = require('node:worker_threads');
const {readAsset, revision} = require('../../../scripts/fetch-embedding-model');
const model = 'all-MiniLM-L6-v2-q8:' + revision;
const dimensions = 384;

async function encoder() {
  const {Tokenizer} = require('@huggingface/tokenizers');
  const {Tensor, InferenceSession} = require('onnxruntime-node');
  const tokenizer = new Tokenizer(JSON.parse(await readAsset('tokenizer.json')), JSON.parse(await readAsset('tokenizer_config.json')));
  const session = await InferenceSession.create(await readAsset('onnx/model_quantized.onnx'), {
    executionProviders:['cpu'], intraOpNumThreads:1, interOpNumThreads:1,
  });
  return async texts => {
    const rows = texts.map(text => {
      const {ids} = tokenizer.encode(text.slice(0,4096));
      return ids.length <= 256 ? ids : [...ids.slice(0,255),ids.at(-1)];
    });
    const width = Math.max(...rows.map(row => row.length));
    const ids = new BigInt64Array(rows.length * width), mask = new BigInt64Array(ids.length);
    rows.forEach((row,i) => {
      ids.set(row.map(BigInt), i*width);
      mask.fill(1n, i*width, i*width+row.length);
    });
    const tensor = data => new Tensor('int64', data, [rows.length, width]);
    const {last_hidden_state:output} = await session.run({
      input_ids:tensor(ids), attention_mask:tensor(mask), token_type_ids:tensor(new BigInt64Array(ids.length)),
    });
    // Normalize the sum of non-padding tokens. This is equivalent to
    // normalizing their mean and keeps short queries independent of padding.
    return rows.map((row,i) => {
      const vector = Array(dimensions).fill(0);
      const start = i*width*dimensions;
      for (let j=0; j<row.length*dimensions; j++) vector[j%dimensions] += output.data[start+j];
      const norm = Math.hypot(...vector);
      if (!norm || !Number.isFinite(norm)) throw new Error('Invalid MiniLM vector');
      return vector.map(x => x/norm);
    });
  };
}

// The native CPU call blocks Node's event loop. One warm worker keeps Slack
// acknowledgments and live voice playback independent of the hourly backfill.
const marker = 'nora-minilm';
if (workerData === marker) {
  encoder().then(run => parentPort.on('message', async texts => parentPort.postMessage(await run(texts))));
}

let worker, active;
const interactive = [], background = [];
function dequeue() {
  if (active) return;
  const job = interactive.shift() || background.shift();
  if (!job) { worker?.unref(); return; }
  active = job;
  try {
    if (!worker) {
      const current = worker = new Worker(__filename, {workerData:marker});
      current.on('error', () => fail(current));
      current.on('exit', () => fail(current));
      current.on('message', vectors => {
        if (worker !== current) return;
        clearTimeout(active.timer);
        active.resolve(vectors);
        active = null;
        dequeue();
      });
    }
    job.timer = setTimeout(fail, 15000, worker);
    worker.ref();
    worker.postMessage(job.texts);
  } catch { fail(worker); }
}
function fail(current) {
  if (current !== worker) return;
  worker = null;
  current?.terminate().catch(()=>{});
  for (const job of [active, ...interactive.splice(0), ...background.splice(0)]) {
    if (!job) continue;
    clearTimeout(job.timer);
    job.reject(new Error('Local embedding unavailable'));
  }
  active = null;
}
async function embed(texts, signal) {
  signal?.throwIfAborted();
  if (!Array.isArray(texts) || texts.some(text => typeof text !== 'string' || !text.trim())) throw new Error('Invalid embedding input');
  const queue = texts.length===1 ? interactive : background;
  const result = [];
  for (let i=0; i<texts.length; i+=4) {
    if (interactive.length + background.length >= 64) throw new Error('Local encoder busy');
    let cancel;
    const rows = await new Promise((resolve,reject) => {
      const job = {texts:texts.slice(i,i+4), resolve, reject};
      cancel = () => {
        // Let an active CPU batch finish without publishing late results.
        const pending = queue.indexOf(job);
        if (pending >= 0) queue.splice(pending, 1);
        reject(signal.reason);
      };
      signal?.addEventListener('abort', cancel, {once:true});
      queue.push(job);
      dequeue();
    }).finally(() => signal?.removeEventListener('abort', cancel));
    signal?.throwIfAborted();
    result.push(...rows);
  }
  return result;
}
// Pay the one-time model startup cost while a meeting is connecting. No
// meeting data is needed. A failed start still gets the usual on-demand retry.
function warm(){
  if(!worker)embed(['warmup']).catch(()=>{});
}
module.exports = {embed,model,dimensions,warm};
