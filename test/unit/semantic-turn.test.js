'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createHmac}=require('node:crypto');
const {verifySlackRequest}=require('../../src/runtime/source-attestation');
const {meetingIntent}=require('../../src/surfaces/slack/meeting-commands');
const {slackResponseModel}=require('../../src/surfaces/slack/conversation-policy');
const {turn,interpret}=require('../../src/surfaces/slack/turn');
const {judge}=require('../../src/runtime/brain/affect/judgment');
const {voiceLookup}=require('../../src/surfaces/meeting/live-lookup');
const {setTimeout:delay}=require('node:timers/promises');

function signed(text) {
  const timestamp=String(Math.floor(Date.now()/1000));
  const event={type:'message',user:'U',channel:'D1',channel_type:'im',text,ts:timestamp+'.01'};
  const body={team_id:'T',event_id:'E',event},rawBody=JSON.stringify(body);
  const signature='v0='+createHmac('sha256','test').update('v0:'+timestamp+':'+rawBody).digest('hex');
  return {event,source:verifySlackRequest({body,rawBody,signature,timestamp,signingSecret:'test',now:new Date()}).attestation};
}
test('one decision for the signed message only and complexity independent of word choice',async()=>{
  const {event,source}=signed('why?');
  let calls=0;
  const social={plan:async()=>{calls++;return {complex:false,route:'followup'}}};
  await interpret({...event,text:'different'},source,social);
  await interpret({...event,thread_ts:'different'},source,social);
  assert.equal(turn(source),undefined);
  await interpret(event,source,social);
  assert.equal(calls,1);
  assert.equal(turn(event),turn(source));
  assert.equal(turn({...event}),undefined);
  assert.equal(slackResponseModel(turn(event)),'claude-sonnet-5-5');
  assert.equal(slackResponseModel({complex:true}),'claude-opus-5-5');
});
test('an explicit task ID can route an effort lookup without relaxing the financial gate',async()=>{
  const {financial}=require('../helpers/guide-replay');
  const {sourceRegion}=require('../helpers/server-source');
  const patterns=require('node:vm').runInNewContext(sourceRegion('const FINANCIAL_PATTERNS =','function containsFinancialContent(')+'\nFINANCIAL_PATTERNS');
  const {socialControl}=require('../../src/runtime/brain/affect/social');
  const {slackConversationPolicy}=require('../../src/surfaces/slack/conversation-policy');
  const prompts=[];
  let route='task_work';
  const social=socialControl({policy:()=>({on:()=>true}),financial,assess:async({dialogue})=>{
    prompts.push(dialogue.latestUtterance);
    return {subject:'speaker_alone',workload:'lookup_requested',move:'work',focus:'current',initiative:false,event:'routine',route};
  }});
  const history=[{role:'assistant',content:'I could not find that field last time.'}];
  const run=async(text,patch={})=>{
    const {event,source}=signed(text);
    await interpret({...event,...patch},source,social,{},history,patterns);
    return turn(source);
  };
  const question='What is the estimate on Teamwork task 89123456?';
  for(const text of [question,'Could you check the estimate for task #321?','Any estimate yet for Teamwork #234?']){
    assert.equal(financial(text),true);
    const decision=await run(text);
    assert.equal(decision?.route,'task_work');
    assert.equal(slackConversationPolicy(decision).attachLiveTools,true);
    assert.doesNotMatch(prompts.at(-1),/\d/);
    assert.equal(financial(text),true);
  }
  const restore='Can you set the estimate on Teamwork task 89123456 back to 15 minutes? Keep it completed and leave repeats off.';
  assert.equal((await run(restore))?.route,'task_work');
  assert.equal(prompts.at(-1),restore.replace('89123456','[id]'));
  assert.equal(await run(restore+' Also 2000.'),undefined);
  const count=prompts.length;
  for(const text of ['Estimate: 5000','Estimate: 5000, task #321','Estimate on task #321 at $75',
    'Estimate on task #321 USD','Budget estimate on task #321','Salary estimate for Teamwork task 123',
    'Check the estimate on task #123.45','Estimate for task #321, plus 5000','Estimate for task #321, passcode is secret']){
    assert.equal(await run(text),undefined,text);
  }
  assert.equal(await run(question,{user:'other'}),undefined);
  assert.equal(await run(question,{channel_type:'channel'}),undefined);
  assert.equal(prompts.length,count);
  route='meet_now';
  assert.equal(await run(question),undefined);
  route='task_work';
  const change='Please change that task to 20 minutes. Keep it completed and leave repeats off.';
  assert.equal((await run(change)).route,'task_work');
  assert.equal(prompts.at(-1),change);
});
test('a signed capability question cannot inherit delivery claims or turn into a recording',async()=>{
  const {memory,financial}=require('../helpers/guide-replay');
  const {profiles}=require('../../src/runtime/brain/emotion');
  const {social}=require('../../src/runtime/brain/affect').createAffectLayer({expression:()=>profiles[4],store:memory(),financial});
  const {videoNotes}=require('../../src/surfaces/slack/video-note');
  const {slackConversationPolicy}=require('../../src/surfaces/slack/conversation-policy');
  const video=videoNotes({financial,queue:assert.fail,post:assert.fail});
  for(const focus of ['current','last','conversation']){
    const {event,source}=signed('Are you able to record that or just draft a script?');
    const history=[{role:'user',content:'How to post a comment'},{role:'assistant',content:'I sent the old file.'}];
    const result=social.render({subject:'speaker_alone',workload:'change_requested',event:'routine',
      focus,move:focus==='current'?'record':'compose',initiative:true,route:'video_help'});
    await interpret(event,source,{plan:async()=>result});
    const decision=turn(source);
    assert.equal(decision.kind,'work');
    assert.equal(slackConversationPolicy(decision).attachLiveTools,false);
    assert.equal(await video.inbound(event,source),null);
    assert.equal(await video.request(event,source,decision),false);
    const current={role:'user',content:event.text};
    assert.deepEqual(social.replyWindow(decision,[...history,current],event.text),
      focus==='current'?[current]:[history[0],current]);
    assert.ok(social.dialoguePrompt(decision));
    assert.match(video.capability(decision),/playable video/);
  }
});
test('immediate meeting interpretation can never supply a destination or turn pasted links into invitations',()=>{
  const url='https://zoom.us/j/12345678901';
  assert.equal(meetingIntent(url,false,{route:'general'}),null);
  assert.equal(meetingIntent('start a Zoom',false,{route:'calendar_book'}),null);
  assert.equal(meetingIntent('join https://example.org/',false,{route:'join_now',url}),null);
  assert.equal(meetingIntent(url+' '+url,false,{route:'join_now'}),null);
  assert.equal(meetingIntent('Can we talk this over live?',false,{route:'meet_now'}).mode,'conversation');
  assert.equal(meetingIntent('Please listen <'+url+'>',false,{route:'take_notes'}).mode,'listen');
});
test('invitation review requires agreement and never shares the participant URL',async()=>{
  const {invitation}=require('../../src/surfaces/slack/turn');
  const event={text:'Could you sit in quietly? https://zoom.us/j/12345678901?pwd=private'};
  const check=async intent=>invitation(event,{route:'take_notes'},async(_,init)=>{
    assert.ok(!init.body.includes('pwd='));
    assert.ok(!init.body.includes('12345678901'));
    return {ok:true,json:async()=>({choices:[{finish_reason:'stop',message:{content:JSON.stringify({intent})}}]})};
  });
  assert.equal(await check('participate'),'general');
  assert.equal(await check('none'),'general');
  assert.equal(await check('listen'),'take_notes');
  assert.equal(await invitation(event,{route:'take_notes'},async()=>({ok:false})),'general');
});
test('the second invitation check can recover availability without starting a meeting or booking',async()=>{
  const {invitation}=require('../../src/surfaces/slack/turn');
  const check=async intent=>invitation({text:'Got 15 minutes for me tomorrow morning?'},{route:'meet_now'},async(_,init)=>{
    const schema=JSON.parse(init.body).response_format.json_schema.schema;
    assert.ok(schema.properties.intent.enum.includes('availability'));
    return {ok:true,json:async()=>({choices:[{finish_reason:'stop',message:{content:JSON.stringify({intent})}}]})};
  });
  assert.equal(await check('availability'),'calendar_read');
  assert.equal(await check('schedule'),'calendar_book');
  assert.equal(await check('participate'),'general');
  assert.equal(await check('none'),'general');
});
test('a model cannot choose permissions or unsupported routes',async()=>{
  for(const field of [{route:'admin'},{complex:'true'},{grant:true},{detail:'approve'},{sources:['all']},{sources:'wiki'}]){
    const data={subject:'unspecified',workload:'none',move:'chat',focus:'current',initiative:false,event:'routine',...field};
    await assert.rejects(judge({apiKey:'test',dialogue:{},post:async()=>({ok:true,json:async()=>({
      choices:[{finish_reason:'stop',message:{content:JSON.stringify(data)}}]})})}));
  }
});
test('voice route is turn-bound, permission checked and deduplicated with provider delegation',async()=>{
  let scope={revision:'1',resources:['p'],catalog:{p:{type:'teamwork'}}};
  const decision={move:'work',route:'roundup'},seen=[];
  const lookup=voiceLookup({bot:'test',direct:true,appraisal:()=>decision,
    scopeNow:()=>scope,available:()=>true,canLookup:()=>true,settleMs:5,
    store:{update:async()=>({changed:true})},references:async()=>{},send:()=>{},logger:{},
    answer:async o=>{seen.push(o.roundup);return {text:'Verified',sources:[]}}});
  function hear(start){lookup.hear({type:'session.input_transcript.delta',start_ms:start,end_ms:start+500,delta:'Bring me up to speed, please.'});}
  hear(0);
  lookup.classified({...decision});
  await delay(15);
  assert.equal(seen.length,0);
  lookup.classified(decision);
  scope={...scope,revision:'2'};
  await delay(15);
  assert.equal(seen.length,0);
  hear(15000);
  lookup.classified(decision);
  await delay(20);
  await lookup.delegate({delegation:{target:'client',id:'id'}});
  lookup.classified(decision);
  await delay(15);
  assert.deepEqual(seen,[true]);
  hear(30000);
  lookup.classified(decision);
  lookup.cancel();
  await delay(15);
  assert.deepEqual(seen,[true]);
});
