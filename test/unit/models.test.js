'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {registry}=require('../../src/runtime/models');
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {once}=require('node:events');
const express=require('express');

test('only compatible operator assignments persist, refresh, and roll back without stale writes',async t=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'nora-models-'));
  t.after(()=>fs.rm(directory,{recursive:true,force:true,maxRetries:3}));
  const opts={directory,postgres:()=>false};
  const a=registry(),control=a.control(opts),b=registry();
  const app=express();
  app.use(express.json(),require('../../src/routes/models')(control));
  const server=app.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const url='http://127.0.0.1:'+server.address().port;
  const put=body=>fetch(url,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  const {assignments,version,choices}=await (await fetch(url)).json();
  for(const id of Object.values(choices).flat())assert.match(id,/^(claude-|gpt-6[.-])/);
  assert.equal(version,0);
  assert.equal(assignments.slack,'gpt-6-luna');
  assert.equal(assignments.voice,'gpt-6-luna');
  assert.equal(assignments.conversation,'claude-sonnet-5-6');
  for(const bad of [null,{}, {...assignments,slack:assignments.fast},{...assignments,other:'a'},{...assignments,screen:assignments.planning}])
    assert.equal((await put({assignments:bad,version})).status,409);
  const change={assignments:{...assignments,slack:'gpt-6.1-terra'},version};
  assert.equal((await put(change)).status,200);
  assert.equal((await put(change)).status,409);
  await b.control(opts).refresh();
  assert.equal(b.model('slack'),'gpt-6.1-terra');
  assert.equal(b.model('voice'),'gpt-6-luna');
  assert.equal((await put({version:1,undo:true})).status,200);
  assert.equal(a.model('slack'),assignments.slack);
  assert.throws(()=>a.model('arbitrary'));
});
test('Claude response budgets use provider-compatible thinking controls',()=>{
  const r=registry();
  assert.equal(r.claude('fast').thinking.type,'disabled');
  assert.deepEqual(r.claude('conversation'),{model:'claude-sonnet-5-6',output_config:{effort:'low'}});
  assert.deepEqual(r.claude('conversation',{format:{type:'json_schema'}}).output_config,
    {effort:'low',format:{type:'json_schema'}});
  assert.equal(r.claude('reasoning').thinking,undefined);
});
test('5.6 upgrades active and undo assignments once and keeps custom routing',async t=>{
  const {keyFor,collaborationStore}=require('../../src/runtime/collaboration-store');
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'nora-models-'));
  t.after(()=>fs.rm(directory,{recursive:true,force:true,maxRetries:3}));
  const opts={directory,postgres:()=>false};
  const control=registry().control(opts);
  const {defaults}=await control.refresh();
  const assignments={...defaults,slack:'gpt-6.1-terra',reasoning:'claude-opus-5-5',conversation:'claude-sonnet-5-5'};
  const previous={...defaults,reasoning:'claude-sonnet-5-5',fast:'claude-sonnet-5-5',conversation:'claude-opus-5-5'};
  await collaborationStore(opts).update(keyFor('brain','model-assignments'),()=>({assignments,previous}));
  const upgraded=await control.refresh();
  assert.deepEqual(upgraded.assignments,{...defaults,slack:'gpt-6.1-terra'});
  assert.equal(upgraded.version,2);
  assert.equal((await registry().control(opts).refresh()).version,2);
  assert.equal(await control.save({version:2,assignments}),null);
  assert.deepEqual((await control.save({version:2,undo:true})).assignments,
    {...defaults,fast:defaults.conversation,reasoning:defaults.conversation,conversation:defaults.reasoning});
});
