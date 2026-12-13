'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createHmac}=require('node:crypto');
const {verifySlackRequest}=require('../../src/runtime/source-attestation');
const {staffGuide,guideKey,selectSections}=require('../../src/surfaces/slack/staff-guide');
const start=Date.parse('2026-12-14T13:30:00-06:00');
function setup(t){
  const old=process.env.NORA_KNOWLEDGE_ENABLED;
  process.env.NORA_KNOWLEDGE_ENABLED='1';
  t.after(()=>{if(old===undefined)delete process.env.NORA_KNOWLEDGE_ENABLED;else process.env.NORA_KNOWLEDGE_ENABLED=old;});
  const cfg={workspace:'T',actors:{},groups:{},resources:{}};
  const guide={version:1,startsAt:start,topic:'new studio',terms:['studio'],sections:[{title:'First day',text:'First day is Monday.'}]};
  const data=new Map(),sent=[],calls=[];
  const store={read:async k=>k===guideKey('T')?structuredClone(guide):data.get(k),update:async(k,f)=>{
    const v=f(data.get(k));if(v)data.set(k,{...v,version:(data.get(k)?.version||0)+1});return {changed:!!v};}};
  const state={now:start,staff:true,select:()=>[1],cfg,data,sent,calls,guide};
  const handle=staffGuide({store,access:{staff:async()=>state.staff,guideMember:async()=>state.member},policy:()=>cfg,financial:t=>t.includes('financial'),
    style:()=>({level:state.level??4,plain:state.plain}),
    post:async(o,msg)=>{sent.push(msg);return {ok:true,ts:'123'};},serialize:(_,f)=>f(),now:()=>state.now,
    select:async input=>{calls.push(input);return state.select(input);}});
  state.run=async(fields={},tamper={},route='general')=>{
    const timestamp=String(Math.floor(state.now/1000));
    const body={team_id:'T',event_id:'evt',event:{type:'message',channel_type:'im',channel:'D1',user:'U1',ts:String(state.now/1000),
      text:'When does the studio start?',...fields}};
    const rawBody=JSON.stringify(body);
    const signature='v0='+createHmac('sha256','test').update('v0:'+timestamp+':'+rawBody).digest('hex');
    const {attestation}=verifySlackRequest({body,rawBody,timestamp,signature,signingSecret:'test',now:new Date(state.now)});
    const event=await require('../helpers/appraised')({...body.event,...tamper},route);
    return handle({...body,event},attestation);
  };
  return state;
}
test('both server and signed event time must be after release, including delayed delivery',async t=>{
  const f=setup(t);f.now--;
  assert.equal(await f.run({ts:String(start/1000)}),false);
  f.now=start;
  assert.equal(await f.run({ts:String((start-1)/1000)}),false);
  assert.equal(f.calls.length,0);
  await f.run();await f.run();
  assert.deepEqual(f.sent,['First day is Monday.']);
  assert.doesNotMatch(JSON.stringify([...f.data]),/Monday|When does/);
});
test('staff guide skips channels, forged events, unrelated work, revoked identities and other people’s follow-ups',async t=>{
  const f=setup(t);
  for(const change of [{channel_type:'mpim'},{channel_type:'channel'},{bot_id:'B'},{channel:'C1'},
    {text:'financial studio question'},
    {subtype:'message_changed'}])assert.equal(await f.run(change),false);
  assert.equal(await f.run({text:'Send my calendar for the studio'},{},'calendar_read'),false);
  assert.equal(await f.run({text:'Schedule a studio meeting'},{},'calendar_book'),false);
  assert.equal(await f.run({},{text:'new studio'}),false);
  f.staff=false;assert.equal(await f.run(),false);
  f.cfg.actors.U1={dmChannel:'D1',actions:['readOnboarding'],revoked:true};
  assert.equal(await f.run(),false);
  assert.equal(f.calls.length,0);
  f.cfg.actors.U1.revoked=false;
  await f.run();f.now+=1000;
  f.select=({previous})=>previous.length?[1]:[];
  for(const change of [{user:'U2'},{channel:'D2'},{thread_ts:'22'}])assert.equal(await f.run({...change,text:'When?'}),false);
  assert.equal(await f.run({text:'When?'}),true);
  assert.deepEqual(f.calls.at(-1).previous,['First day']);
  f.now+=3600001;
  assert.equal(await f.run({text:'When?'}),false);
});
test('authorized DMs are understood without trigger terms and hand off unrelated work',async t=>{
  const f=setup(t);
  delete f.guide.terms;
  f.select=()=>[];
  assert.equal(await f.run({text:'not a question'}),false);
  assert.equal(f.calls.length,1);
  f.select=()=>[1];
  assert.equal(await f.run({text:'Where do I begin?'}),true);
  assert.deepEqual(f.sent,['First day is Monday.']);
  assert.deepEqual(f.calls.at(-1).passages,f.sent);
});
test('multi-turn DM uses only prior approved evidence and never crosses a revision',async t=>{
  const f=setup(t);
  f.guide.sections.push({title:'Travel',text:'Take the shuttle.'});
  f.select=()=>[1,2];
  await f.run();
  f.now+=1000;
  f.select=input=>{
    assert.deepEqual(input.previous,['First day','Travel']);
    return [2];
  };
  await f.run({text:'how do I get there?'});
  assert.deepEqual(f.sent,['First day is Monday.\n\nTake the shuttle.','Take the shuttle.']);
  f.now+=1000;
  f.guide.version++;
  f.select=()=>[];
  await f.run({text:'when?'});
  assert.deepEqual(f.calls.at(-1).previous,[]);
  assert.equal(f.sent.length,2);
});

test('an indirect follow-up can switch sections without importing facts from another event',async t=>{
  for(const question of require('../helpers/guide-replay').indirectFollowups)await t.test(question,async t=>{
    const f=setup(t);
    const cutover='Stop adding work to ClickUp and switch to Teamwork on February 5. This is separate from the migration planning meeting.';
    const prep='Bring open tasks only, grouped by project, with estimates. Leave completed tasks behind.';
    f.guide.sections=[{title:'ClickUp cutover to Teamwork',text:cutover},{title:'Migration meeting prep',text:prep}];
    await f.run({text:'When do we switch?'});
    let calls=0;
    f.select=input=>selectSections(input,async(_,opts)=>{
      const body=JSON.parse(opts.body),message=JSON.parse(body.messages[1].content);
      assert.equal(body.store,false);
      assert.equal(body.response_format.json_schema.schema.required[0],'focus');
      assert.deepEqual(message.previousAnswer,[calls===0?cutover:prep]);
      const value={focus:'migration planning meeting',primary:2,second:null,
        request:++calls===1?'onboarding_question':'unanswered_employee_question'};
      return {ok:true,json:async()=>({choices:[{finish_reason:'stop',message:{content:JSON.stringify(value)}}]})};
    });
    for(const text of [question,'what exact day though?']){
      f.now+=1000;
      await f.run({text},{},'followup');
    }
    assert.equal(calls,2);
    assert.equal(f.sent[1],prep);
    assert.match(f.sent[2],/onboarding guide/);
    assert.doesNotMatch(f.sent[2],/February|Bring/);
    assert.doesNotMatch(JSON.stringify([...f.data]),/migration planning meeting|February|what should/);
  });
});
test('membership rechecked on delivery, with no fallback to broader permissions',async t=>{
  const f=setup(t);
  f.guide.memberDomain='example.test';
  f.member=true;
  f.select=()=>{f.member=false;return [1];};
  await f.run();
  assert.equal(f.sent.length,0);
  f.now+=1000;
  assert.equal(await f.run(),false);
  assert.equal(f.calls.length,1);
});

test('short approvals do not cross DM turns, delayed receipts or audit failures',async()=>{
  const {followsProposal}=require('../../src/surfaces/slack/conversation-audit');
  const prior={inbound_ts:'12.1',handling_status:'delivered',response_slack_timestamps:['12.2']};
  const current={inbound_ts:'14.3'};
  const confirm=rows=>followsProposal({listSlackConversationAudit:async input=>{
    assert.deepEqual(input,{channel:'D1',user:'U1',limit:2});
    return rows;
  }},'D1','U1',prior.inbound_ts,current.inbound_ts);
  assert.equal(await confirm([current,prior]),true);
  for(const rows of [[],[current],[prior,current],[current,{...prior,inbound_ts:'13.0'}],
    [current,{...prior,handling_status:'failed'}],[current,{...prior,response_slack_timestamps:['14.4']}]]){
    assert.equal(await confirm(rows),false);
  }
  assert.equal(await followsProposal({},'D1','U1','12.1','14.3'),false);
});

test('only approved supportive wording can be chosen and neutral or direct preferences suppress it',async t=>{
  const f=setup(t);
  f.guide.leads=['We can take it slowly.'];
  f.select=()=>({ids:[1],lead:1,text:'unexpected'});
  for(const [level,plain] of [[10,false],[10,false],[0,false],[8,true]]){
    f.now+=1000;f.level=level;f.plain=plain;await f.run();
  }
  assert.deepEqual(f.sent,['We can take it slowly. First day is Monday.',...Array(3).fill('First day is Monday.')]);
});
test('a missing detail cannot be supplied by model text or an unrelated passage',async t=>{
  const f=setup(t);
  f.select=async input=>selectSections(input,async(_,opts)=>{
    const first=JSON.parse(opts.body).response_format.json_schema.name==='route';
    const value=first?{route:'possible'}:{request:'unanswered_employee_question',primary:1,second:0,extra:'invented'};
    return {ok:true,json:async()=>({choices:[{finish_reason:'stop',message:{content:JSON.stringify(value)}}]})};
  });
  await f.run({text:'what is the parking policy?'});
  assert.match(f.sent[0],/onboarding guide/);
  assert.doesNotMatch(f.sent[0],/Monday|invented/);
});
test('recheck staff and publication immediately before posting, reject unsupported selections and financial content',async t=>{
  for(const mode of ['revoke','revision','disabled','expired','invalid','financial','empty']){
    const f=setup(t);
    f.select=()=>{
      if(mode==='revoke')f.staff=false;
      if(mode==='revision')f.guide.version++;
      if(mode==='disabled')f.guide.disabled=true;
      if(mode==='expired')f.guide.expires=start;
      return mode==='invalid'?[52]:mode==='empty'?[]:[1];
    };
    if(mode==='financial')f.guide.sections[0].text='financial';
    await f.run();
    assert.equal(f.sent.length,0,mode);
  }
});
test('the classifier can only select sections for an onboarding question',async()=>{
  for(const request of ['client_delivery','other','perform_action','onboarding_question']){
    const result=await selectSections({question:'join?',headings:['Welcome']},async(_,opts)=>{
      const body=JSON.parse(opts.body);
      assert.equal(body.store,false);
      if(body.response_format.json_schema.name==='route'){
        assert.equal(JSON.parse(body.messages[1].content).guide,undefined);
        return {ok:true,json:async()=>({choices:[{finish_reason:'stop',message:{content:'{"route":"possible"}'}}]})};
      }
      return {ok:true,json:async()=>({choices:[{finish_reason:'stop',message:{content:JSON.stringify({request,primary:1,second:0})}}]})};
    });
    assert.deepEqual(result,request==='onboarding_question'?[1]:[]);
  }
});
test('whole onboarding pack stays private before release and for unverified accounts',async t=>{
  const {guide}=setup(t);
  const {replay}=require('../helpers/guide-replay');
  const never=()=>{throw Error('Unapproved access');};
  for(const controls of [{at:start-1000},{staff:false}]){
    const {summary,results}=await replay(guide,'Studio',{...controls,select:never});
    assert.ok(results.length>100);
    assert.equal(summary.calls,0);
    assert.deepEqual(summary.daily,{});
  }
});
test('model selections stay within the approved guide and evaluation exports only counts',async t=>{
  const {guide}=setup(t);
  const {replay}=require('../helpers/guide-replay');
  const {summary}=await replay(guide,'Studio',{select:async ({previous})=>previous.length?'gap':[1]});
  assert.ok(summary.daily.guideReply>100);
  assert.ok(summary.daily.guideGap>0);
  assert.equal(summary.daily.guideGap,summary.daily.guideFollowup);
  assert.doesNotMatch(JSON.stringify(summary),/monday|studio|D1|U1/i);
});
