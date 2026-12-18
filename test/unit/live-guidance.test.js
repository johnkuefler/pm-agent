'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {shareDecoder}=require('../../src/surfaces/meeting/share-decoder');
const {coach,guidance,observation,reference}=require('../../src/surfaces/meeting/live-guidance');
const {voiceLookup}=require('../../src/surfaces/meeting/live-lookup');

test('guidance requires invitation, a meaningful new view and the floor, then retires on completion',()=>{
  const s={view:'start'},spoken=[];
  let free=true;
  const see=(view,notice,at)=>observation(s,view,notice,()=>free,x=>spoken.push(x),at);
  see('home','risk',1);
  coach(s,{screen:'guide',move:'work'},'Guide me',()=>false,10);
  see('home','progress',100);
  see('home selected','wait',200);
  free=false;see('menu','risk',201);free=true;
  assert.equal(spoken.length,0);
  see('form','progress',500);
  see('form focus','progress',1000);
  assert.equal(spoken.length,1);
  see('saved','done',12000);
  assert.equal(spoken.length,2);assert.equal(guidance(s,12000),undefined);
  see('home','progress',22001);assert.equal(spoken.length,2);
});
test('watch is quiet between meaningful events and opts out on request, expiration and financial speech',()=>{
  const s={view:'Home'};
  coach(s,{screen:'watch',move:'work'},'private',()=>true,0);
  assert.equal(s.goal,undefined);
  coach(s,{screen:'watch',move:'work'},'Watch for a conflict',()=>false,0);
  observation(s,'form','progress',()=>true,assert.fail,100);
  assert.equal(guidance(s,601000),undefined);
  coach(s,{screen:'stop',move:'pause'},'Enough',()=>false,1000);
  assert.equal(s.goal,undefined);
  assert.equal(reference(s,{visibleSubject:'wrong'}),undefined);
  assert.equal(reference(s,{visibleSubject:'form'}),'form');
});
test('bounded decoder handles split and multiple images and cannot emit after abort',()=>{
  const proc=new EventEmitter(),signal=new AbortController(),frames=[];
  proc.stdin=new EventEmitter();proc.stdout=new EventEmitter();proc.stdin.write=()=>{};proc.kill=()=>{};
  const push=shareDecoder({frame:f=>frames.push(f),failed:assert.fail,signal:signal.signal,run:()=>proc});
  push(Buffer.alloc(2));
  proc.stdout.emit('data',Buffer.from([255,216,1,255]));
  proc.stdout.emit('data',Buffer.from([217,255,216,2,255,217]));
  assert.deepEqual(frames.map(f=>f[2]),[1,2]);
  signal.abort();proc.stdout.emit('data',Buffer.from([255,216,3,255,217]));
  assert.equal(frames.length,2);
});
test('visual read carries only a grounded subject, rechecks audience and drops a superseded answer',async()=>{
  for(const change of ['none','window','audience']){
    const desired={view:'Review list: Bridge repair'},decision={route:'knowledge',visibleSubject:'Bridge repair',sources:['teamwork']};
    let screen=desired,revision=1,question,receipt;
    const sent=[];
    const bridge=voiceLookup({bot:'b',available:()=>true,scopeNow:()=>({revision,resources:[],catalog:{}}),screen:()=>screen,
      appraisal:()=>decision,store:{update:async(k,fn)=>{receipt=fn(receipt);return {changed:true};}},
      send:m=>sent.push(m),references:async()=>'',logger:{},answer:async q=>{
        question=q.question;
        if(change==='window')screen=null;
        if(change==='audience')revision++;
        return {text:'A verified change',sources:[{resource:'project',documentId:'d'}]};
      }});
    bridge.hear({type:'session.input_transcript.delta',delta:'What is its status?',start_ms:0,end_ms:50});
    await bridge.delegate({delegation:{target:'client',id:'a'}});
    assert.match(question,/Bridge repair/);
    assert.doesNotMatch(receipt.question,/Bridge repair/);
    assert.equal(JSON.stringify(sent).includes('verified change'),change==='none');
    if(change==='none'){
      const fact=bridge.context().checked;
      assert.ok(fact);
      assert.equal(bridge.takeCheck('invented'),undefined);
      assert.equal(bridge.takeCheck(fact),fact);assert.equal(bridge.takeCheck(fact),undefined);
    }
    bridge.cancel();
  }
});
