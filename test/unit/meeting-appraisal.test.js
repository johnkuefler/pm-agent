'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');
const { createMeetingAppraisal, conversationalVoice } = require('../../src/runtime/brain/meeting-appraisal');

test('meeting voice scales everyday energy and softens difficult news at every expressive level', () => {
  assert.equal(conversationalVoice(0), '');
  for (let level = 1; level <= 10; level++) {
    const voice = conversationalVoice(level);
    assert.match(voice, level <= 3 ? /gentle lift/ : level <= 6 ? /upbeat from the first words/ : /bright and animated/);
    assert.match(voice, /For difficult news or a correction, soften/);
  }
});

function fixture(classify, options = {}) {
  const cues = [];
  let end = 0, allowed = true;
  const appraisal = createMeetingAppraisal({ classify, available: () => allowed,
    publish: state => cues.push(state), settleMs: 2, ...options });
  function fragment(delta, gap = 2000) {
    end += gap;
    appraisal.hear({ delta, start_ms: end, end_ms: end += 100 });
  }
  return { ...appraisal, cues, fragment, revoke: () => { allowed = false; } };
}

test('a blocked launch can recover after partial progress and a routine follow-up', async t => {
  const events = ['setback', 'progress', 'routine', 'resolved', 'routine'];
  const inputs = [];
  const f = fixture(async ({ turn, prior }) => {
    inputs.push({ turn, prior });
    return { event: events.shift(), issueIndex: prior ? 0 : -1 };
  });
  t.after(f.reset);
  f.fragment('The launch'); f.fragment(' is blocked.', 0);
  for (const line of ['We have one signature.', 'What time tomorrow?', 'The other reviewer signed.', 'Who owns the budget?']) {
    await delay(12); f.fragment(line);
  }
  await delay(12);
  assert.equal(inputs[0].turn, 'The launch is blocked.');
  assert.equal(inputs[1].prior, inputs[0].turn);
  assert.deepEqual(f.cues, ['concerned', 'encouraged', 'steady', 'relieved', 'steady']);
});

test('unrelated resolutions and expired concerns cannot trigger relief', async t => {
  t.mock.timers.enable({apis:['setTimeout','Date'],now:10000});
  const step=async ms=>{t.mock.timers.tick(ms);await Promise.resolve();};
  let event = 'setback', issueIndex = -1;
  const f = fixture(async ({issues}) => ({ event, issueIndex: issues.length ? issueIndex : -1 }), { lifetimeMs: 20 });
  t.after(f.reset);
  f.fragment('Launch A is blocked.'); await step(8);
  event = 'resolved';
  f.fragment('Project B shipped.'); await step(8);
  event = 'setback';
  f.fragment('Launch A is blocked.'); await step(8);await step(37);
  issueIndex = 0; event = 'resolved';
  f.fragment('The launch is clear.'); await step(8);
  assert.deepEqual(f.cues, ['concerned', 'encouraged', 'concerned', 'steady', 'encouraged']);
});

test('stale, revoked, malformed and failed appraisals do not steer speech', async t => {
  const requests = [];
  const f = fixture(input => new Promise((resolve, reject) => requests.push({ input, resolve, reject })));
  t.after(f.reset);
  for (const text of ['First sentence.', 'Second sentence.', 'Third sentence.', 'Fourth sentence.']) {
    f.fragment(text); await delay(8);
  }
  requests[0].resolve({ event: 'setback', issueIndex: -1 });
  requests[1].reject(new Error('timed out'));
  requests[2].resolve({ event: 'arbitrary instructions', issueIndex: 0 });
  f.revoke(); requests[3].resolve({ event: 'strain', issueIndex: -1 });
  await delay(8);
  assert.ok(requests[0].input.signal.aborted);
  assert.deepEqual(f.cues, []);
});

for(const group of [true,false]){
test('a failed settled assessment retries once without another caption or duplicate delegation, group='+group,async t=>{
  for(const recover of [true,false]){
    const calls=[],received=[];
    const f=fixture(async({turn})=>{
      calls.push(turn);
      if(calls.length===1 || !recover)throw Error('provider unavailable');
      return {event:'routine',issueIndex:-1,move:'work',initiative:false,focus:'current',route:'knowledge'};
    },{acoustic:true,group:()=>group,onDecision:d=>received.push(d)});
    t.after(f.reset);
    f.resume(true);f.fragment('Who approves this estimate?');f.pause(true,2100);
    const [a,b]=await Promise.all([f.resolve(),f.resolve()]);
    assert.equal(a,b);
    assert.equal(received.length,recover?1:0);
    assert.equal(await f.resolve(),a);
    assert.deepEqual(calls,['Who approves this estimate?','Who approves this estimate?']);
    assert.equal(f.inFlight(),false);
  }
});
test('a cancelled assessment cannot retry against a later turn, group='+group,async t=>{
  let calls=0,reject;
  const f=fixture(()=>{calls++;return new Promise((_,fail)=>{reject=fail;});},{acoustic:true,group:()=>group});
  t.after(f.reset);
  f.resume(true);f.fragment('What changed?');f.pause(true,2100);
  const result=f.resolve();
  f.resume(true);reject(Error('cancelled'));
  assert.equal(await result,null);
  assert.equal(calls,1);
});
}

test('latency of rolling speech captions does not trigger a preview of an incomplete question',async t=>{
  t.mock.timers.enable({apis:['setTimeout','Date'],now:10000});
  const calls=[];
  const f=fixture(async({turn})=>{calls.push(turn);return {event:'routine',issueIndex:-1};},
    {acoustic:true,captionMs:120,group:()=>false,now:Date.now});
  t.after(f.reset);
  f.resume(true);f.fragment('What did');
  f.pause(false,3000);t.mock.timers.tick(400);
  assert.deepEqual(calls,[]);
  f.hear({start_ms:2100,end_ms:2960,delta:' the slide say'});
  t.mock.timers.tick(120);
  assert.deepEqual(calls,['What did the slide say']);
  f.resume(true);f.fragment('Next question');
  f.pause(false,9000);t.mock.timers.tick(300);
  f.pause(true);t.mock.timers.tick(1);
  assert.equal(calls.at(-1),'Next question');
});

test('stable solo captions start at the first pause and late words supersede them',async t=>{
  t.mock.timers.enable({apis:['setTimeout','Date'],now:10000});
  const calls=[];
  const f=fixture(({turn})=>new Promise(resolve=>calls.push({turn,resolve})),
    {acoustic:true,captionMs:120,group:()=>false,now:Date.now});
  t.after(f.reset);
  const result={event:'routine',move:'work',initiative:false,focus:'current',issueIndex:-1};
  f.resume(true);
  f.fragment('What did we decide');
  t.mock.timers.tick(185);
  f.pause(false);
  t.mock.timers.tick(1);
  assert.equal(calls.length,1);
  f.fragment(' on this call?',0);
  calls[0].resolve({...result,route:'history'});
  await Promise.resolve();
  assert.equal(f.decision(),null);
  assert.equal(f.timing(),null);
  f.pause(true);t.mock.timers.tick(2);
  assert.equal(calls[1].turn,'What did we decide on this call?');
  t.mock.timers.tick(415);
  calls[1].resolve({...result,route:'this_meeting'});
  await Promise.resolve();
  assert.equal(f.decision().route,'this_meeting');
  assert.deepEqual(f.timing(),{interpretMs:415,attempts:2,captionWaitMs:2});
  f.resume(true);
  assert.equal(f.timing(),null);
});

test('group review saves the final attempt for the addressee of a rolling question',async t=>{
  t.mock.timers.enable({apis:['setTimeout','Date'],now:10000});
  const calls=[];
  const f=fixture(async({turn})=>{
    calls.push(turn);
    return {event:'routine',move:'pause',initiative:false,focus:'current',issueIndex:-1};
  },{acoustic:true,group:()=>true,captionMs:180});
  t.after(f.reset);
  f.resume(true);f.fragment('Jamie');f.pause(true);
  t.mock.timers.tick(200);await Promise.resolve();
  f.fragment(' do you think',0);t.mock.timers.tick(320);
  f.fragment(' Nora can hear us',0);t.mock.timers.tick(480);await Promise.resolve();
  assert.deepEqual(calls,['Jamie','Jamie do you think Nora can hear us']);
  assert.equal(f.decision()?.move,'pause');
});
test('a delegation resolves the final caption once after two obsolete partial captions',async t=>{
  const calls=[];
  const f=fixture(async({turn})=>{
    calls.push(turn);
    return {move:'work',focus:'current',initiative:false,event:'routine',issueIndex:-1,route:'history'};
  },{acoustic:true});
  t.after(f.reset);
  f.resume(true);f.fragment('What');f.pause(true);
  await f.resolve();
  f.fragment(' did we',0);await f.resolve();
  f.fragment(' see on the last call?',0);
  assert.equal(f.decision(),null);
  const [a,b]=await Promise.all([f.resolve(),f.resolve()]);
  assert.equal(a.route,'history');
  assert.equal(a,b);
  f.fragment(' Actually',0);await f.resolve();
  assert.deepEqual(calls,['What','What did we','What did we see on the last call?']);
});

for(const mode of ['early delegation','late delegation','group','continued speech'])test('last stable caption shares the final check: '+mode,async t=>{
  t.mock.timers.enable({apis:['setTimeout','Date'],now:10000});
  const calls=[];
  const f=fixture(async({turn})=>{
    calls.push(turn);
    return {move:'work',focus:'current',initiative:false,event:'routine',issueIndex:-1,route:'history'};
  },{acoustic:true,captionMs:120,group:()=>mode==='group',now:Date.now});
  t.after(f.reset);
  f.resume(true);f.fragment('What');f.pause(true);t.mock.timers.tick(500);
  f.fragment(' did',0);t.mock.timers.tick(500);
  f.fragment(' we',0);t.mock.timers.tick(280);
  f.fragment(' see?',0);t.mock.timers.tick(350);
  assert.equal(calls.length,2);
  if(mode==='early delegation')await f.resolve();
  if(mode==='continued speech')f.resume(false);
  t.mock.timers.tick(500);
  if(['group','continued speech'].includes(mode)){
    assert.equal(calls.length,2);
    return;
  }
  assert.equal(calls.length,3);
  assert.equal((await f.resolve()).route,'history');
  assert.deepEqual(calls,['What','What did','What did we see?']);
});

test('a late group addressee and screen request can replace two incomplete captions once',async t=>{
  t.mock.timers.enable({apis:['setTimeout','Date'],now:10000});
  const calls=[];
  const f=fixture(async({turn})=>{
    calls.push(turn);
    return {event:'routine',issueIndex:-1,move:'work',initiative:false,focus:'current',screen:'watch'};
  },{acoustic:true,group:()=>true,captionMs:120,now:Date.now});
  t.after(f.reset);
  f.resume(true);
  f.fragment('Nora');f.pause(false,4300);f.pause(true);
  t.mock.timers.tick(450);
  assert.equal(calls.length,0);
  t.mock.timers.tick(50);
  f.fragment(' could you tell me',0);t.mock.timers.tick(500);
  f.fragment(' when it changes?',0);t.mock.timers.tick(500);
  const decision=await f.resolve();
  assert.equal(calls.length,3);
  assert.equal(calls.at(-1),'Nora could you tell me when it changes?');
  assert.equal(decision.screen,'watch');
  f.resume(true);
  assert.equal(f.decision(),null);
});

test('a late group question can finish after three obsolete fragments but can never reopen after new speech',async t=>{
  t.mock.timers.enable({apis:['setTimeout','Date'],now:20000});
  const calls=[];
  const f=fixture(async({turn})=>{
    calls.push(turn);
    return {event:'routine',issueIndex:-1,move:'work',initiative:false,focus:'current',route:'knowledge'};
  },{acoustic:true,group:()=>true,captionMs:120,now:Date.now});
  t.after(f.reset);
  for(const resume of [true,false]){
    f.resume(true);
    f.fragment('I mean the estimate.');
    f.pause(false,2500);f.pause(true);
    t.mock.timers.tick(520);
    for(const part of [' Who',' needs to',' approve it?']){
      f.fragment(part,0);
      if(resume && part.endsWith('?'))f.resume(true);
      t.mock.timers.tick(530);
    }
    await Promise.resolve();
    assert.equal(Boolean(f.decision()),!resume);
  }
  assert.equal(calls.filter(s=>s.endsWith('approve it?')).length,1);
  assert.equal(calls.at(-1),'I mean the estimate. Who needs to approve it?');
  f.fragment(' Extra',0);t.mock.timers.tick(800);
  assert.equal(calls.length,7);
});
test('final punctuation releases a pending revision on the same audio clock exactly once',async t=>{
  t.mock.timers.enable({apis:['setTimeout','Date'],now:10000});
  const calls=[];
  const f=fixture(async({turn})=>{
    calls.push(turn);
    return {event:'routine',issueIndex:-1,move:'work',initiative:false,focus:'current'};
  },{acoustic:true,group:()=>true,captionMs:120,now:Date.now});
  t.after(f.reset);
  f.resume(true);f.fragment('What');f.pause(false,2300);f.pause(true);
  t.mock.timers.tick(550);
  f.fragment(' changed',0);t.mock.timers.tick(20);
  f.fragment('?',0);t.mock.timers.tick(5);
  assert.deepEqual(calls,['What','What changed?']);
  await f.resolve();t.mock.timers.tick(600);
  assert.equal(calls.length,2);
});

test('rolling captions leave room for repeated questions and a short follow-up',async t=>{
  t.mock.timers.enable({apis:['setTimeout','Date'],now:10000});
  const calls=[];
  const f=fixture(async({turn})=>{
    calls.push(turn);
    return {move:'work',focus:'current',initiative:false,event:'routine',issueIndex:-1,route:'history'};
  },{acoustic:true,captionMs:120,group:()=>false,now:Date.now});
  t.after(f.reset);
  for(let i=0;i<4;i++){
    f.resume(true);f.fragment('What did');
    f.pause(false);t.mock.timers.tick(120);await Promise.resolve();
    f.fragment(' we decide?',0);f.pause(true);t.mock.timers.tick(3);await Promise.resolve();
    assert.equal(f.decision().route,'history');
  }
  assert.equal(calls.length,8);
  f.resume(true);f.fragment('What did');f.pause(false);t.mock.timers.tick(250);
  assert.equal(calls.length,8);
  f.fragment(' we decide?',0);f.pause(true);
  assert.equal((await f.resolve()).route,'history');
  f.resume(true);f.fragment('Why?');f.pause(true);
  assert.equal((await f.resolve()).route,'history');
  assert.deepEqual(calls.slice(8),['What did we decide?','Why?']);
});

test('disabled access skips classification and the per-minute limit bounds spend', async t => {
  let calls = 0;
  const f = fixture(async () => { calls++; return { event: 'routine', issueIndex: -1 }; });
  t.after(f.reset);
  for (let i = 0; i < 10; i++) { f.fragment('What time is it?'); await delay(8); }
  assert.equal(calls, 8);
  assert.equal(f.reviewing(),false);
  const disabled = fixture(() => assert.fail('unexpected classifier call'));
  t.after(disabled.reset);
  disabled.revoke(); disabled.fragment('Can you hear me?'); await delay(8);
  assert.deepEqual(disabled.cues, []);
});

test('silence separators leave in-flight classifications alone', async t => {
  let finish, calls = 0;
  const f = fixture(() => { calls++; return new Promise(resolve => { finish = resolve; }); });
  t.after(f.reset);
  f.fragment('The release is blocked.'); await delay(8);
  f.fragment('   ', 0); f.fragment('', 0);
  finish({ event: 'setback', issueIndex: -1 }); await delay(8);
  assert.deepEqual(f.cues, ['concerned']);
  assert.equal(calls, 1);
});

test('voice decisions come from the current acoustic turn only, including late and revised captions',async t=>{
  const requests=[],observed=[];
  const f=fixture(input=>new Promise(resolve=>requests.push({input,resolve})),{acoustic:true,onDecision:d=>observed.push(d.move)});
  t.after(f.reset);
  const value={event:'routine',move:'close',initiative:false,focus:'current',issueIndex:-1};
  f.resume(true);f.fragment('That covers it.');await delay(9);
  assert.equal(requests.length,0);
  f.pause();await delay(9);
  assert.equal(f.inFlight(),true);
  f.resume(false);f.fragment(' One more question.',0);
  assert.equal(f.inFlight(),false);
  requests[0].resolve(value);await delay(9);
  assert.equal(f.decision(),null);
  f.pause();await delay(9);
  requests[1].resolve({...value,move:'work'});await delay(9);
  assert.deepEqual(observed,['work']);
  assert.equal(f.decision().move,'work');
  f.resume(true);assert.equal(f.decision(),null);
  f.fragment('Thanks.');f.pause();await delay(9);f.reset();requests[2].resolve(value);
  await delay(8);assert.deepEqual(observed,['work']);
});

test('small speech gaps preserve the final assessment, stale closing can only extend listening',async t=>{
  const queue=[];
  const f=fixture(input=>new Promise(resolve=>queue.push({input,resolve})),{acoustic:true});
  t.after(f.reset);
  const close={event:'routine',move:'close',initiative:false,focus:'current',issueIndex:-1};
  f.resume(true);f.fragment('That');f.pause(false);await delay(10);
  assert.equal(queue.length,0);
  f.resume(false);f.fragment(' settles it.',0);f.pause(false);await delay(10);
  assert.equal(queue.length,1);
  f.resume(false);f.fragment(' One more',0);f.pause(false);await delay(10);
  f.fragment(' question?',0);await delay(10);assert.equal(queue.length,1);
  f.pause(true);await delay(10);
  assert.equal(queue.length,2);
  assert.match(queue[1].input.turn,/One more question/);
  queue[0].resolve(close);await delay(10);
  assert.equal(f.decision(),null);assert.equal(f.checkingClose(),true);
  queue[1].resolve({...close,move:'work'});await delay(10);
  assert.equal(f.decision().move,'work');assert.equal(f.checkingClose(),false);
  f.resume(true);assert.equal(f.checkingClose(),false);
});

test('returning to an older issue uses its own risk and never crosses a reset', async t => {
  const results = [['setback',-1],['progress',-1],['resolved',1],['resolved',0]];
  const memories = [];
  const f = fixture(async ({issues}) => {
    memories.push(issues); const [event,issueIndex] = results.shift();
    return {event,issueIndex};
  });
  t.after(f.reset);
  for(const line of ['Oak launch is blocked.', 'Maple won an award.', 'Oak can ship again.']) {
    f.fragment(line); await delay(10);
  }
  assert.equal(memories[2][1].anchor,'Oak launch is blocked.');
  assert.deepEqual(f.cues,['concerned','encouraged','relieved']);
  f.reset(); f.fragment('Legal approved.'); await delay(10);
  assert.deepEqual(memories.at(-1),[]);
  assert.equal(f.cues.at(-1),'steady');
});

test('partial statements produce no cue before a validated result', async t=>{
  const f=fixture(async()=>({event:'progress',issueIndex:-1,move:'untrusted'}));
  t.after(f.reset);
  f.fragment('Good news. One reviewer signed off,');
  f.fragment(" but Legal hasn't.",0);
  assert.equal(f.decision(),null);
  await delay(10);assert.equal(f.decision(),null);
});
