'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createVoiceFloor } = require('../../src/surfaces/meeting/voice-floor');

function packet(value, ms = 20) {
  const pcm = Buffer.alloc(ms * 48);
  for (let i = 0; i < pcm.length; i += 2) pcm.writeInt16LE(value, i);
  return pcm.toString('base64');
}

test('transients cannot cancel a lookup before speech or after a progress cue, sustained speech still interrupts',()=>{
  for(const shared of [true,false]){
    let starts=0;
    const floor=createVoiceFloor({direct:!shared,group:()=>shared,current:()=>true,send(){},
      reading:()=>true,resume(){starts++;}});
    floor.input(packet(800,250));
    floor.input(packet(0,1300));
    assert.equal(starts,1);
    for(const ms of [20,40,80]){
      floor.input(packet(900,ms));
      floor.input(packet(0,350));
      assert.equal(starts,1);
    }
    for(let i=0;i<5;i++)floor.input(packet(900));
    assert.equal(starts,2);
  }
});

test('a video handoff waits through queued playback and releases on silence or reset',()=>{
  let at=0;
  const f=createVoiceFloor({current:()=>true,now:()=>at,send(){}});
  assert.equal(f.talking(),false);
  f.input(packet(800,250));
  assert.equal(f.talking(),true);
  assert.equal(f.finishingSpeech(),false);
  f.input(packet(0,1200));
  assert.equal(f.talking(),false);
  f.output({type:'session.output_audio.delta',delta:packet(660,900)});
  at=750;
  assert.equal(f.talking(),true);
  assert.equal(f.finishingSpeech(),true);
  at=1100;
  assert.equal(f.talking(),false);
  assert.equal(f.finishingSpeech(),false);
  f.output({type:'session.output_audio.delta',delta:packet(660,900)});
  f.reset();
  assert.equal(f.talking(),false);
});

test('only queued audible speech can stand in for a checked restatement',()=>{
  const f=createVoiceFloor({current:()=>true,send(){}});
  f.input(packet(800,250));
  f.output({type:'session.output_transcript.delta',delta:'The result'});
  assert.equal(f.bufferedReply(),false);
  f.output({type:'session.output_audio.delta',delta:packet(660)});
  assert.equal(f.bufferedReply(),true);
  f.input(packet(800,400));
  assert.equal(f.bufferedReply(),false);
});

test('late AI invitations have one outcome on the original turn and never replay an audible answer',()=>{
  const decision={invited:true};
  const floor=createVoiceFloor({current:()=>true,group:()=>true,send(){},recoverInvitation:assert.fail});
  floor.input(packet(800,200));floor.input(packet(0,1200));
  floor.output({type:'session.output_audio.delta',delta:packet(650)});
  floor.invited(decision);floor.invited(decision);floor.input(packet(0,1900));
  assert.equal(floor.stats.invitedTurns,1);
  floor.input(packet(800,200));floor.input(packet(0,1200));floor.invited(decision);
  floor.reset();floor.invited(decision);
  assert.equal(floor.stats.invitedTurns,2);assert.equal(floor.stats.missedInvites,1);
});
test('quality counts invited silence once and measures fast ordinary audio separately',()=>{
  const f=createVoiceFloor({current:()=>true,appraisal:()=>({invited:true}),send(){}});
  f.input(packet(800,200));f.input(packet(0,1200));
  f.input(packet(800,200));f.input(packet(0,1200));
  f.output({type:'session.output_audio.delta',delta:packet(680)});
  f.reset();
  assert.equal(f.stats.invitedTurns,2);assert.equal(f.stats.missedInvites,1);
  assert.equal(f.stats.ordinaryTurns,1);assert.equal(f.stats.ordinaryFast,1);
});
test('a buffered solo opening avoids the long appraisal timeout while groups and lookups wait',()=>{
  for(const mode of ['solo','group','lookup','closing']){
    const sent=[];
    const floor=createVoiceFloor({direct:true,current:()=>true,group:()=>mode==='group',nativeReply:()=>true,checkingClose:()=>mode==='closing',
      waitingForLine:()=>mode==='lookup',send:e=>sent.push(e),reviewing:()=>true,inFlight:()=>true});
    floor.input(packet(800,220));floor.hear('Which color?');floor.input(packet(0,500));
    floor.output({type:'session.output_audio.delta',delta:packet(600)});
    floor.input(packet(0,950));
    assert.equal(sent.length,mode==='solo'?1:0);
  }
});
test('a prepared group answer skips idle caption time but still waits for an active addressee check',()=>{
  const sent=[];
  let running=true;
  const floor=createVoiceFloor({current:()=>true,group:()=>true,nativeReply:()=>true,
    reviewing:()=>true,inFlight:()=>running,send:e=>sent.push(e)});
  floor.input(packet(800,240));floor.input(packet(0,500));
  floor.output({type:'session.output_audio.delta',delta:packet(600)});
  floor.input(packet(0,790));
  assert.equal(sent.length,0);
  running=false;
  floor.input(packet(0,40));
  assert.equal(sent.length,1);
});

test('a complete buffered answer gets a shorter hold than an undecided turn, never over a possible close',()=>{
  for(const closing of [false,true]){
    const sent=[];
    const floor=createVoiceFloor({current:()=>true,group:()=>true,nativeReply:()=>true,
      reviewing:()=>true,inFlight:()=>true,checkingClose:()=>closing,send:e=>sent.push(e)});
    floor.input(packet(800,240));floor.input(packet(0,500));
    floor.output({type:'session.output_audio.delta',delta:packet(600)});
    floor.input(packet(0,1050));
    assert.equal(sent.length,closing?0:1);
  }
});

test('progress audio cannot make a slow read count as a fast conversation',()=>{
  let now=0;
  const floor=createVoiceFloor({current:()=>true,send(){},progress:()=>true,now:()=>now});
  const audio={type:'session.output_audio.delta',delta:packet(640)};
  floor.input(packet(800,200));floor.input(packet(0,1100));
  floor.output(audio);
  assert.equal(floor.stats.onsetSamples,0);
  now=3200;
  floor.submitted('Answer',false,0);
  floor.output(audio);
  assert.equal(floor.stats.lookupStarts,1);
  assert.equal(floor.stats.lookupFast||0,0);
  assert.equal(floor.stats.ordinaryTurns||0,0);
});

test('group assessment overlaps the pause without releasing an aside or speaking mid-thought',()=>{
  const phases=[],sent=[];
  let reviewing=true,decision;
  const floor=createVoiceFloor({direct:true,group:()=>true,current:()=>true,send:e=>sent.push(e),
    pause:final=>phases.push(final),reviewing:()=>reviewing,inFlight:()=>reviewing,
    appraisal:()=>decision,endTurn:()=>decision?.move==='pause'?'quiet':undefined});
  floor.input(packet(900,200));floor.hear('Anyone ready?');
  floor.input(packet(0,460));
  assert.deepEqual(phases,[false,true]);
  floor.output({type:'session.output_audio.delta',delta:packet(760)});
  floor.input(packet(0,1200));assert.deepEqual(sent,[]);
  reviewing=false;decision={move:'pause'};
  floor.input(packet(0));assert.equal(floor.stats.quietTurns,1);
  decision={detail:'unfinished'};
  floor.input(packet(900,200));floor.hear('Would you?');
  floor.output({type:'session.output_audio.delta',delta:packet(760)});
  floor.input(packet(0,1700));assert.deepEqual(sent,[]);
  floor.input(packet(900,300));floor.input(packet(0,2400));assert.deepEqual(sent,[]);
});

test('group mic transients leave an opening intact, sustained speech takes the floor',()=>{
  const sent=[];
  const floor=createVoiceFloor({direct:true,group:()=>true,current:()=>true,send:e=>sent.push(e)});
  const audio={type:'session.output_audio.delta',delta:packet(760)};
  floor.input(packet(900,140));floor.hear('Ready?');
  floor.input(packet(0,600));floor.output(audio);
  floor.input(packet(900,40));assert.deepEqual(sent,[]);
  floor.input(packet(0,40));assert.deepEqual(sent,[audio]);
  floor.input(packet(900,80));assert.equal(sent.length,1);
  floor.input(packet(900,20));assert.equal(sent.at(-1).type,'nora.yield');
  floor.output(audio);assert.equal(sent.length,2);
});

test('a speaker can interrupt buffered playback after the last packet left the relay',()=>{
  for(const elapsed of [850,1800]){
    let now=0;
    const sent=[];
    const floor=createVoiceFloor({current:()=>true,group:()=>true,send:e=>sent.push(e.type),now:()=>now});
    floor.input(packet(800,200));
    for(let i=0;i<12;i++)floor.output({type:'session.output_audio.delta',delta:packet(750,120)});
    floor.input(packet(0,1100));
    now+=elapsed;
    floor.input(packet(800,40));assert.equal(sent.length,12);
    floor.input(packet(800,120));floor.input(packet(800,200));
    assert.equal(sent.filter(t=>t==='nora.yield').length,elapsed===850?1:0);
  }
});

test('a direct social invitation can recover once in a solo room before a handoff',()=>{
  const decision={invited:true,move:'chat'};
  let retries=0;
  const floor=createVoiceFloor({direct:true,group:()=>false,current:()=>true,send(){},
    appraisal:()=>decision,recoverInvitation(){retries++;}});
  floor.input(packet(800,220));floor.input(packet(0,1100));
  for(let i=0;i<40;i++)floor.input(packet(0,120));
  assert.equal(retries,1);
});

test('only a still-current unanswered invitation gets one silent retry on measured room silence',()=>{
  for(const path of ['missed','interrupt','mute','revision','played','lookup','blocked','aside','solo']){
    let retries=0,blocked=false,decision={invited:path!=='aside'};
    const floor=createVoiceFloor({direct:true,group:()=>path!=='solo',current:()=>true,send(){},
      appraisal:()=>decision,waitingForLine:()=>blocked,recoverInvitation(){retries++;}});
    floor.input(packet(800,140));floor.hear('Hello?');floor.input(packet(0,640));
    floor.input(packet(0,1200));assert.equal(retries,0);
    if(path==='interrupt'){decision=null;floor.input(packet(800,180));}
    if(path==='mute')floor.reset();
    if(path==='revision')decision={invited:true};
    if(path==='played')floor.output({type:'session.output_audio.delta',delta:packet(780)});
    if(path==='blocked')blocked=true;
    if(path==='lookup')floor.submitted('approved',false,Date.now());
    for(let i=0;i<40;i++)floor.input(packet(0,120));
    assert.equal(retries,path==='missed'?1:0,path);
  }
});

test('a group review can silence tentative speech before release and cannot block the next turn',()=>{
  let reviewing=true, quiet=true;
  const sent=[];
  const floor=createVoiceFloor({current:()=>true,reviewing:()=>reviewing,send:e=>sent.push(e.delta),
    endTurn:()=>quiet?'quiet':undefined});
  const speak=text=>{
    floor.input(packet(800,160));
    floor.hear('A turn.');
    floor.output({type:'session.output_transcript.delta',delta:text});
    floor.input(packet(0,1100));
  };
  speak('unsolicited');
  assert.deepEqual(sent,[]);
  reviewing=false;
  floor.input(packet(0,300));
  assert.equal(floor.stats.quietTurns,1);
  assert.deepEqual(sent,[]);
  quiet=false;
  reviewing=true;
  speak('invited');
  floor.input(packet(0,800));
  assert.deepEqual(sent,['invited']);
});

test('speech cues adjust the pause on the audio clock and late cues cannot reopen a turn', () => {
  for (const [text, pause, detail] of [['What time?', 820], ['Let me think.', 3500,'thinking'], ['and then', 2200,'unfinished'],
    ['Two things. First, the copy.', 2200,'unfinished'], ['um', 2200,'unfinished'], ['the launch is approved', 1080]]) {
    const sent = [];
    const floor = createVoiceFloor({ current: () => true, appraisal:()=>({detail}), send: e => sent.push(e.delta) });
    const caption = { type:'session.output_transcript.delta', delta:'answer' };
    floor.input(packet(800));
    floor.hear(text.slice(0,3));
    floor.hear(text.slice(3));
    floor.output(caption);
    floor.input(packet(0,pause-20));
    assert.deepEqual(sent, [], text);
    floor.input(packet(0));
    floor.hear('Hold on');
    floor.output(caption);
    assert.deepEqual(sent, ['answer','answer']);
  }
});

test('only a tentative closing extends the normal pause, never a question, and the hold is bounded',()=>{
  for(const [text,checking,ms] of [['question?',true,820],['another turn',false,1080],['closing',true,2040]]) {
    const sent=[],phases=[];
    const floor=createVoiceFloor({current:()=>true,send:e=>sent.push(e),pause:final=>phases.push(final),checkingClose:()=>checking});
    floor.input(packet(900));floor.hear(text);
    floor.output({type:'session.output_transcript.delta',delta:'answer'});
    floor.input(packet(0,ms-20));
    assert.deepEqual(sent,[]);
    floor.input(packet(0));assert.equal(sent.length,1);
    assert.deepEqual(phases,[false,true]);
  }
});

test('direct questions can release earlier without shortening incomplete thoughts or group pauses',()=>{
  for(const [direct,detail,word,ms] of [[true,'ordinary','Ready?',640],[false,'ordinary','Ready?',820],
    [true,'ordinary','Ready',1080],[true,'unfinished','Ready?',2200],[true,'thinking','Ready?',3500]]){
    const output=[],phases=[];
    const floor=createVoiceFloor({direct,current:()=>true,appraisal:()=>({detail}),
      pause:final=>phases.push(final),send:event=>output.push(event)});
    floor.input(packet(800,160));
    floor.hear(word);
    floor.output({type:'session.output_audio.delta',delta:packet(750)});
    floor.input(packet(0,ms-20));
    assert.equal(output.length,0);
    floor.input(packet(0));
    assert.deepEqual(phases,[false,true]);
    assert.equal(output.length,1);
  }
});
test('a completed question can settle before playback without granting the floor early',()=>{
  const phases=[];
  const floor=createVoiceFloor({direct:true,current:()=>true,send(){},pause:final=>phases.push(final)});
  floor.input(packet(800,120));
  floor.hear('What is the status of Oak?');
  floor.input(packet(0,460));
  assert.deepEqual(phases,[false,true]);
  assert.equal(floor.stats.turns,0);
  floor.input(packet(0,200));
  assert.equal(floor.stats.turns,1);
});
test('a trailing word in direct conversation arrives before the unpunctuated final assessment',()=>{
  const phases=[];
  const floor=createVoiceFloor({direct:true,current:()=>true,send(){},pause:final=>phases.push(final)});
  floor.input(packet(800,120));
  floor.hear('Update on Oak');
  floor.input(packet(0,980));
  assert.deepEqual(phases,[false]);
  floor.hear(' Lantern');
  floor.input(packet(0,100));
  assert.deepEqual(phases,[false,true]);
});
test('a matching reviewed opening can restart immediately after a withheld sentence',()=>{
  let waiting=true,clock=0;
  const sent=[],caption=delta=>({type:'session.output_transcript.delta',delta});
  const audio={type:'session.output_audio.delta',delta:packet(750)};
  const floor=createVoiceFloor({current:()=>true,send:e=>sent.push(e.delta),now:()=>clock,waitingForLine:()=>waiting});
  floor.output(caption('Wrong'));floor.output(audio);
  waiting=false;floor.submitted('No reason was given.',false,0,false,()=>assert.fail('unexpected recovery'));
  clock=70;floor.output(caption('yet'));floor.output(audio);
  assert.deepEqual(sent,[]);
  clock=180;floor.output(caption('No reason'));floor.output(audio);
  assert.deepEqual(sent,['No reason',audio.delta]);
  clock=4000;floor.input(packet(0));
});

test('a current assessment can finish after the caption deadline without exposing an unreviewed answer',()=>{
  for(const stalled of [false,true]){
    let active=true,waiting=false;
    const sent=[];
    const floor=createVoiceFloor({direct:true,current:()=>true,send:e=>sent.push(e.delta),
      reviewing:()=>active,inFlight:()=>active,waitingForLine:()=>waiting});
    const caption=delta=>({type:'session.output_transcript.delta',delta});
    floor.input(packet(900)); floor.hear('Please help me with that message');
    floor.input(packet(0,1080)); floor.output(caption('Invented promise'));
    floor.input(packet(0,1700));
    assert.deepEqual(sent,[]);
    if(stalled){
      floor.input(packet(0,2300));assert.equal(floor.stats.turns,1);
    }else{
      active=false;waiting=true;floor.input(packet(0));
      floor.submitted('Reviewed');waiting=false;floor.output(caption('Reviewed'));
      assert.deepEqual(sent,['Reviewed']);
    }
  }
});

for (const path of ['checked','native','deadline','interrupted','stalled']) {
  test('early voice stays paired with its caption across a pending AI decision: '+path,()=>{
    let clock=100,reviewing=true,waiting=false,withheld=false;
    const sent=[],first={type:'session.output_transcript.delta',delta:'Opening'},
      audio={type:'session.output_audio.delta',delta:packet(750)};
    const floor=createVoiceFloor({direct:true,current:()=>true,send:e=>sent.push(e),
      now:()=>clock,reviewing:()=>reviewing,waitingForLine:audible=>{
        if(audible && waiting)withheld=true;
        return waiting;
      }});
    floor.input(packet(900));floor.hear('An ordinary question');
    floor.output(first);
    floor.input(packet(0,1080));floor.output(audio);
    assert.deepEqual(sent,[]);
    if(path==='interrupted') {
      floor.input(packet(900,160));reviewing=false;floor.input(packet(0,1100));
      assert.deepEqual(sent,[]);return;
    }
    if(path==='native')reviewing=false;
    if(path==='deadline')floor.input(packet(0,1520));
    if(path==='checked') {
      waiting=true;
      floor.input(packet(0));assert.equal(withheld,true);
      waiting=false;
    }
    if(path==='checked'||path==='stalled'){
      floor.submitted('Final');clock+=500;floor.input(packet(0));
      const next={...first,delta:'Final'};
      floor.output(next);floor.output(audio);
      assert.deepEqual(sent,[next,audio]);return;
    }
    floor.input(packet(0));floor.input(packet(0));
    assert.deepEqual(sent,[first,audio]);
  });
}

test('a caller resuming after a thinking pause invalidates the tentative opening', () => {
  const sent = [];
  let detail='thinking';
  const floor = createVoiceFloor({current:()=>true, appraisal:()=>({detail}),send:e=>sent.push(e)});
  floor.input(packet(800));
  floor.hear('Let me think');
  floor.input(packet(0,1200));
  floor.output({type:'session.output_audio.delta',delta:packet(700)});
  floor.input(packet(0,300));
  floor.input(packet(800,400));
  detail='ordinary';
  floor.hear(' actually, Friday?');
  floor.input(packet(0,1200));
  assert.deepEqual(sent, []);
  assert.equal(floor.stats.extendedPauses,1);
  assert.equal(floor.stats.turns,1);
});

test('playback waits for measured quiet, discards an interrupted opening, and releases the next sentence intact', () => {
  let now = 0, turns = 0, valid = true;
  const sent = [];
  const floor = createVoiceFloor({ current: () => valid, now: () => now,
    endTurn: () => { turns++; }, send: e => sent.push(e) });
  const output = (value, end_ms) => ({ type:'session.output_audio.delta', delta:packet(value), end_ms });
  floor.input(packet(900));
  floor.output(output(750,20));
  now += 3000; // a stalled network has delivered no evidence of a pause
  floor.input(packet(0,500));
  assert.deepEqual(sent,[]);
  floor.input(packet(900));
  floor.output(output(0,40));
  const first = output(700,60), second = output(800,80);
  floor.input(packet(0,600)); floor.output(first);
  floor.input(packet(0,480)); floor.output(second);
  assert.deepEqual(sent,[first,second]);
  assert.equal(turns,1);
  floor.input(packet(900));
  assert.equal(sent.at(-1), second);
  floor.input(packet(0));
  for (let i = 0; i < 4; i++) floor.input(packet(900));
  assert.equal(sent.at(-1), second);
  floor.input(packet(900));
  assert.equal(sent.at(-1).type,'nora.yield');
  const count = sent.length;
  floor.output(output(900,100)); valid = false;
  floor.input(packet(0,1500));
  assert.equal(sent.length,count);
});

test('first audio splits the read from routing and delivery without counting later lookups or storing speech',()=>{
  const times=[];
  let clock=10000;
  const floor=createVoiceFloor({current:()=>true,send(){},now:()=>clock,onTiming:m=>times.push(m)});
  const turn=()=>{
    floor.input(packet(900,160));clock+=1080;floor.input(packet(0,1080));
  };
  const play=()=>floor.output({type:'session.output_audio.delta',delta:packet(800)});
  turn();
  const started=clock+180;
  clock=started+75;
  floor.submitted('private',false,started);
  clock+=650;
  play();play();
  assert.deepEqual(times,[{onsetMs:1985,quietMs:1080,beforeReadMs:1260,readMs:75,afterReadMs:650}]);
  clock+=1200;
  turn();play();
  floor.submitted('late',false,clock);play();
  assert.deepEqual(times[1],{onsetMs:1080,quietMs:1080});
  assert.equal(times.length,2);
});
test('a complete reply that starts during the final pause is buffered intact', () => {
  const sent = [];
  const floor = createVoiceFloor({ current: () => true, send: event => sent.push(event),
    endTurn: withheld => { assert.equal(withheld, false); } });
  floor.input(packet(1000));
  floor.input(packet(0, 400));
  const first = { type: 'session.output_audio.delta', delta: packet(600) };
  const caption = { type: 'session.output_transcript.delta', delta: 'Hold the release.' };
  floor.output(first);
  floor.output(caption);
  assert.deepEqual(sent, []);
  floor.input(packet(0, 680));
  assert.deepEqual(sent, [first, caption]);
});

test('a superseded phrase stays silent through handoff until a new acoustic onset', () => {
  let restart;
  const sent = [];
  const floor = createVoiceFloor({ current: () => true, send: event => sent.push(event),
    endTurn: withheld => { restart = withheld; } });
  const audio = value => ({ type: 'session.output_audio.delta', delta: packet(value) });
  floor.input(packet(1000));
  floor.output(audio(600));
  floor.input(packet(1000, 400));
  floor.output(audio(700));
  floor.input(packet(0, 1100));
  assert.equal(restart, true);
  floor.output(audio(750));
  floor.output({ type: 'session.output_audio.delta', delta: packet(0, 180) });
  floor.output(audio(900));
  assert.deepEqual(sent.filter(event => event.delta !== packet(0, 180)), [audio(900)]);
});

test('mute, session replacement and constant background noise cannot release stale or indefinitely held audio', () => {
  const sent = [];
  const floor = createVoiceFloor({ current: () => true, send: e => sent.push(e) });
  floor.input(packet(900));
  floor.output({ type:'session.output_transcript.delta', delta:'obsolete' });
  floor.reset();
  for (let i=0; i<160; i++) floor.input(packet(550));
  floor.output({ type:'session.output_transcript.delta', delta:'fresh' });
  assert.deepEqual(sent.map(e=>e.delta),['fresh']);
});
