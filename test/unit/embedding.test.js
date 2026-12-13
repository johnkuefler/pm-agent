'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const {existsSync} = require('node:fs');
const {embed,model,dimensions} = require('../../src/runtime/brain/embedding');
const {readAsset} = require('../../scripts/fetch-embedding-model');

test('the encoder rejects invalid inputs before allocating a worker', async () => {
  assert.equal(dimensions,384);
  assert.match(model,/^all-MiniLM-L6-v2-q8:[a-f0-9]{40}$/);
  assert.deepEqual(await embed([]),[]);
  for (const input of ['text', ['  '], [1], [null]]) await assert.rejects(embed(input), /Invalid embedding input/);
  await assert.rejects(embed(['cancelled'],AbortSignal.abort()), {name:'AbortError'});
  await assert.rejects(readAsset('../other'), /Unknown MiniLM asset/);
});

// A source-only checkout can run tests without downloading anything. Railway
// and developers who ran npm run build also exercise real, offline inference.
const built = existsSync(require('node:path').join(__dirname,'../../embedding-model'));
const options = {skip:built ? false : 'Run npm run build to install the pinned MiniLM assets'};
const dot = (a,b) => a.reduce((s,x,i)=>s+x*b[i],0);
test('offline paraphrases rank correctly with padding, long inputs and multiple CPU batches', options, async () => {
  const docs = [
    'Our workshop is famous for handcrafted ceramic vases.',
    'Incoming media inquiries go to the communications lead.',
    'Trade partners can purchase cartons of twelve units at wholesale.',
    'Parcels leave our warehouse within two business days.',
    'Rinse in lukewarm water and avoid abrasive sponges.',
    'Long synthetic record. '.repeat(300),
  ];
  const results = await embed(docs);
  assert.equal(results.length,docs.length);
  for(const vector of results) {
    assert.equal(vector.length,dimensions);
    assert.ok(Math.abs(Math.hypot(...vector)-1)<1e-6);
  }
  const queries = ['What are they famous for making by hand?', 'Which teammate handles reporters?',
    'Can a retailer buy in bulk?', 'How soon can a customer expect their package to ship?', 'How do I wash this safely?'];
  const singles = await Promise.all(queries.map(async q => (await embed([q]))[0]));
  for(const [index,vector] of singles.entries()) {
    const scores = results.map(row=>dot(row,vector));
    assert.equal(scores.indexOf(Math.max(...scores)),index);
  }
});
test('queued and active cancellation do not leak a late answer into the next request', options, async () => {
  const signal = new AbortController();
  const work = embed(Array(9).fill('A private draft.'), signal.signal);
  const question = embed(['An unrelated question.'], signal.signal);
  signal.abort();
  await assert.rejects(work, {name:'AbortError'});
  await assert.rejects(question, {name:'AbortError'});
  const sample = 'Return the package to the warehouse.';
  const [one] = await embed([sample]);
  const [two] = await embed([sample]);
  assert.ok(dot(one,two) > 0.999);
});
test('an interactive query can finish before the next scheduled bulk batch', options, async () => {
  const order = [];
  const work = embed(Array(9).fill('A long pending workflow.')).then(()=>order.push('bulk'));
  const q = embed(['How is this handled?']).then(()=>order.push('single'));
  await Promise.all([work,q]);
  assert.deepEqual(order,['single','bulk']);
});
