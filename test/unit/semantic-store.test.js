'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {semanticStore}=require('../../src/runtime/brain/semantic-store');

function fixture() {
  const calls=[];
  const db={DB_SCHEMA:'nora_test',async q(sql,params) {
    calls.push({sql,params});
    return {rows:[]};
  }};
  return {calls,db,store:semanticStore({db,dimensions:2,model:'trial'})};
}
const doc={key:'binding',type:'wiki',id:"a's page.md",version:'abc',checkedAt:122};
test('semantic schema is lazy, shares initialization and retries after a transient failure',async()=>{
  const {calls,store,db}=fixture();
  const q=db.q;
  db.q=async()=>{throw new Error('offline');};
  await assert.rejects(store.ensure(),/offline/);
  db.q=q;
  await Promise.all([store.ensure(),store.list(),store.ensure()]);
  assert.equal(calls.length,2);
  assert.match(calls[0].sql,/CREATE TABLE IF NOT EXISTS nora_test\.semantic_context/);
  assert.match(calls[0].sql,/public\.vector\[\]/);
  assert.match(calls[1].sql,/CASE WHEN model=\$1 AND dimensions=\$2 THEN revision END/);
  assert.deepEqual(calls[1].params,['trial',2]);
});
test('only offsets and vectors are written in one atomic replacement, even when the last passage disappears',async()=>{
  const {calls,store}=fixture();
  await store.replace({...doc,title:'private title',chunks:[
    {start:0,end:6,vector:[1,0],text:'private text'},{start:4,end:9,vector:Float32Array.of(-1,0)}]});
  assert.equal(calls.length,2);
  assert.match(calls[1].sql,/ON CONFLICT .* DO UPDATE/);
  assert.match(calls[1].sql,/WHERE d.checked_at<=excluded.checked_at/);
  assert.ok(!calls[1].sql.includes(doc.id));
  assert.deepEqual(calls[1].params,[doc.key,doc.id,'wiki','abc','trial',2,122,[0,4],[6,9],['[1,0]','[-1,0]']]);
  await store.replace({...doc,chunks:[],checkedAt:123});
  assert.deepEqual(calls[2].params.slice(-4),[123,[],[],[]]);
});
test('a refresh only touches the exact version and removal never crosses document pairs',async()=>{
  const {calls,store}=fixture();
  await store.touch([]);
  await store.remove([]);
  assert.equal(calls.length,0);
  const records=[doc,{key:'other',id:'overview.md',version:'def'}];
  await store.touch(records,222);
  assert.deepEqual(calls[1].params,[222,['binding','other'],[doc.id,'overview.md'],['abc','def'],'trial',2]);
  assert.match(calls[1].sql,/d.model=\$5 AND d.dimensions=\$6/);
  await store.remove(records);
  assert.deepEqual(calls[2].params,[['binding','other'],[doc.id,'overview.md']]);
  assert.match(calls[2].sql,/\(d.binding,d.document\)=\(r.binding,r.document\)/);
});
test('empty grants do no work and scope, model and freshness filter before ranking one hit per document',async()=>{
  const {calls,store}=fixture();
  assert.deepEqual(await store.search([], [1,0]),[]);
  assert.deepEqual(await store.search(['a'], [1,0],0),[]);
  assert.equal(calls.length,0);
  const cutoff=Date.now()-86400000;
  await store.search(['a'],[1,0],2);
  const {sql,params}=calls[1];
  assert.match(sql,/allowed AS MATERIALIZED[^;]*binding=ANY\(\$1::text\[\]\) AND model=\$2 AND dimensions=\$3 AND checked_at>\$4/);
  assert.match(sql,/FROM allowed a CROSS JOIN LATERAL[^;]*public\.<=>[^;]*LIMIT 1[^;]*LIMIT \$6/);
  assert.deepEqual(params.slice(0,3),[['a'],'trial',2]);
  assert.ok(cutoff<=params[3] && params[3]<=Date.now()-86400000);
  assert.deepEqual(params.slice(-2),['[1,0]',2]);
});
test('malformed and oversized replacements cannot clear a previous embedding',async()=>{
  const {calls,store}=fixture();
  for(const vector of [[0,0],[1,2,3],[NaN,1],[1,Infinity]]) {
    await assert.rejects(store.replace({...doc,chunks:[{start:0,end:1,vector}]}),/Invalid context vector/);
    await assert.rejects(store.search(['binding'],vector),/Invalid context vector/);
  }
  await assert.rejects(store.replace({...doc,chunks:[{start:2,end:2,vector:[1,2]}]}),/Invalid context passages/);
  await assert.rejects(store.replace({...doc,chunks:Array(513)}),/Invalid context passages/);
  assert.equal(calls.length,0);
});
