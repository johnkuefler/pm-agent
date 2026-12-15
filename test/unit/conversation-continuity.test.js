'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {socialControl}=require('../../src/runtime/brain/affect/social');
const {profiles}=require('../../src/runtime/brain/emotion');
const {workingMemory}=require('../../src/surfaces/slack/working-memory');
const financial=t=>t.includes('restricted');
const social=level=>socialControl({financial,expression:()=>profiles[level],policy:()=>({on:()=>true})});
const turn={move:'reflect',event:'routine',focus:'last',workload:'none',initiative:false,route:'general'};
const messages=items=>items.map((content,i)=>({role:i%2?'assistant':'user',content}));

test('a private clarification retains the question and subject across reactions, even at zero',()=>{
  const history=messages(['We announced the Make Digital acquisition to both teams.','Big news.',
    'It was. We are all excited.','Great!','How do you feel about it?','What happened?','The Make Digital announcement']);
  for (const level of [0,7,10]) {
    const s=social(level),d=s.render(turn);
    assert.equal(d.conversational,true);
    assert.equal(d.signals.socialOnly,true);
    assert.equal(s.dialoguePrompt(d).volatile,profiles[level].instruction);
    assert.deepEqual(s.replyWindow(d,history,history.at(-1).content,true),history);
    assert.ok(s.replyWindow(d,history,history.at(-1).content,false).length<history.length);
  }
});

test('private continuity stops at tool, financial and approval boundaries and respects a work request',()=>{
  const s=social(6),d=s.render(turn);
  for (const barrier of ['restricted','https://example.test','Confirm time 123456abcdef',[{type:'tool_result'}]]) {
    const h=messages(['private',barrier,'We did it','Great','Thoughts?']);
    assert.deepEqual(s.replyWindow(d,h,'Thoughts?',true),h.slice(-3));
  }
  assert.equal(s.render({...turn,workload:'change_requested'}).kind,'work');
});

test('only human questions since the last disclosure boundary can inform the guide',async()=>{
  const s=social(7);
  const classify=history=>require('../../src/surfaces/slack/turn').classify(
    {channel_type:'im'},null,{plan:async()=>s.render(turn)},'What about that?',{},history,[/restricted/]);
  for(const reply of ['restricted','https://example.test',[{type:'tool_result'}]]) {
    const h=messages(['old topic',reply,'We did it','Great!']);
    const d=await classify(h);
    assert.deepEqual(d.recentQuestions,['We did it']);
    assert.deepEqual(s.replyWindow(d,h.concat({role:'user',content:'What about that?'}),'What about that?',true).map(m=>m.content),
      ['We did it','Great!','What about that?']);
  }
  const d=await classify(messages(['What sets the project apart?','A confidential detail']));
  assert.deepEqual(s.replyWindow(d,[{role:'user',content:'Thoughts?'}],'Thoughts?',true).map(m=>m.content),
    ['What sets the project apart?','Thoughts?']);
});

test('day evidence contains only delivered same-day shared activity after staff verification',async()=>{
  const at=Date.parse('2026-12-15T00:00:00Z');
  const e={type:'message',channel_type:'im',user:'U',channel:'D',ts:String(at/1000),text:'How was your day?'};
  const r={channel_id:'D',user_id:'U',channel_type:'im',handling_status:'delivered',response_kind:'meeting_status',
    received_at:new Date(at-2000),responded_at:new Date(at-1000),inbound_text:'do not include this'};
  let staff=true,reads=0;
  const m=workingMemory({store:{read:async()=>null},financial,actorFor:()=> 'T/U',access:{staff:async()=>staff},
    historyRows:async()=>{reads++;return [r,...[{user_id:'X'},{channel_id:'X'},{thread_ts:'123'},
      {responded_at:new Date(at+1000)},{handling_status:'failed'},{received_at:new Date(at-86400000)}]
      .map(x=>({...r,...x,metadata:{quality:{verifiedTasks:1}}}))];}});
  const source={},d={kind:'reflect'};
  await m.prepare(e,source);
  const day=await m.dayContext(source,d);
  assert.match(day,/coordinating a meeting/);
  assert.doesNotMatch(day,/task updates|do not include/);
  assert.equal(await m.dayContext(source,{kind:'work'}),'');
  staff=false;
  assert.equal(await m.dayContext(source,d),'');
  assert.equal(reads,1);
});
