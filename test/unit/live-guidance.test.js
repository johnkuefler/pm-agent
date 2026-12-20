'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {shareDecoder}=require('../../src/surfaces/meeting/share-decoder');
const {coach,guidance,observation,reference}=require('../../src/surfaces/meeting/live-guidance');
const {voiceLookup}=require('../../src/surfaces/meeting/live-lookup');
const {flush}=require('../../src/surfaces/meeting/live-guidance');

test('a request made during startup survives a busy first result and fires once at quiet',()=>{
  const share={},sent=[],speak=msg=>sent.push(msg);
  coach(share,{screen:'watch',move:'work'},'Alert me when approved',()=>false,100);
  assert.equal(guidance(share,200).mode,'watch');
  observation(share,'Approved','done',()=>false,speak,300);
  share.inspecting=true;flush(share,()=>true,speak,400);
  assert.equal(sent.length,0);
  share.inspecting=false;
  flush(share,()=>true,speak,500);flush(share,()=>true,speak,600);
  assert.equal(sent.length,1);assert.equal(share.goal,undefined);
});
test('silence never replays a superseded, cancelled, or expired result',()=>{
  for(const change of ['replaced','stop','expired','new request']){
    const s={view:'Before'};
    coach(s,{screen:'watch',move:'work'},'Watch',()=>false,0);
    observation(s,'Ready','done',()=>false,assert.fail,200);
    if(change==='replaced')observation(s,'Review','wait',()=>true,assert.fail,300);
    if(change==='stop')coach(s,{screen:'stop'},'',()=>false,300);
    if(change==='new request')coach(s,{screen:'guide',move:'work'},'Guide',()=>false,300);
    flush(s,()=>true,assert.fail,change==='expired'?700000:400);
    assert.equal(s.pending,undefined);
  }
});
test('bounded prior views cannot authorize a new task and a stale record cannot prompt a conflict',()=>{
  const s={};
  for(let i=0;i<10;i++)observation(s,String(i),'wait',()=>true,assert.fail,i);
  assert.deepEqual(s.earlier,['5','6','7','8']);
  assert.equal(reference(s,{visibleSubject:'6'}),undefined);
  observation(s,'9','conflict',()=>true,assert.fail,100);
  observation(s,'9','conflict',()=>false,assert.fail,101,'stale');
  let seen=0;
  flush(s,()=>true,(_,check)=>{assert.equal(check,'stale');seen++;return false;},102);
  assert.equal(seen,1);assert.equal(s.nextCue,undefined);
  observation(s,'9','conflict',()=>true,(_,check)=>{assert.equal(check,'fresh');seen++;},103,'fresh');
  assert.equal(seen,2);assert.equal(s.nextCue,10103);
});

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
test('an early delegation cannot turn a teammate aside into a project lookup or a spoken denial',async()=>{
  const sent=[];
  const bridge=voiceLookup({bot:'b',available:()=>true,scopeNow:()=>({revision:'one'}),canLookup:()=>false,
    answer:assert.fail,store:{update:assert.fail},resolve:async()=>({move:'pause'}),
    send:m=>sent.push(m),logger:{}});
  bridge.hear({type:'session.input_transcript.delta',delta:'Can you help after lunch?',start_ms:0,end_ms:50});
  await bridge.delegate({delegation:{target:'client',id:'launch'}});
  assert.equal(sent.some(e=>e.type==='session.commentary.append'),false);
  assert.equal(bridge.waitingForLine(),false);
  bridge.cancel();
});
test('a project miss can clarify a current screen but cannot borrow another share or make a second lookup',async()=>{
  for(const replaced of [true,false]){
    let screen={view:'Moss'},receipt,reads=0;
    const sent=[],decision={route:'knowledge',sources:['teamwork']};
    const bridge=voiceLookup({bot:'b',available:()=>true,scopeNow:()=>({revision:1,resources:[],catalog:{}}),screen:()=>screen,
      appraisal:()=>decision,store:{update:async(k,fn)=>{receipt=fn(receipt);return {changed:true};}},
      send:m=>sent.push(m),logger:{},answer:async()=>{
        reads++;
        if(replaced)screen={view:'Other'};
        return {text:'Which project?',needsProject:true,sources:[]};
      }});
    bridge.hear({type:'session.input_transcript.delta',delta:'Compare this to Teamwork',start_ms:0,end_ms:50});
    await bridge.delegate({delegation:{target:'client',id:'a'}});
    assert.equal(reads,1);
    assert.equal(sent.some(m=>m.content.includes('visible name')),!replaced);
    assert.doesNotMatch(JSON.stringify(receipt),/Moss|Other/);
    bridge.cancel();
  }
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
