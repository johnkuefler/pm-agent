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
  const handle=staffGuide({store,access:{staff:async()=>state.staff},policy:()=>cfg,financial:t=>t.includes('financial'),
    post:async(o,msg)=>{sent.push(msg);return {ok:true,ts:'123'};},serialize:(_,f)=>f(),now:()=>state.now,
    select:async input=>{calls.push(input);return state.select(input);}});
  state.run=(fields={},tamper={})=>{
    const timestamp=String(Math.floor(state.now/1000));
    const body={team_id:'T',event_id:'evt',event:{type:'message',channel_type:'im',channel:'D1',user:'U1',ts:String(state.now/1000),
      text:'When does the studio start?',...fields}};
    const rawBody=JSON.stringify(body);
    const signature='v0='+createHmac('sha256','test').update('v0:'+timestamp+':'+rawBody).digest('hex');
    const {attestation}=verifySlackRequest({body,rawBody,timestamp,signature,signingSecret:'test',now:new Date(state.now)});
    return handle({...body,event:{...body.event,...tamper}},attestation);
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
    {text:'financial studio question'},{text:'Send my calendar for the studio'},{text:'Schedule a studio meeting'},
    {text:'not a question'},{subtype:'message_changed'}])assert.equal(await f.run(change),false);
  assert.equal(await f.run({},{text:'new studio'}),false);
  f.staff=false;assert.equal(await f.run(),false);
  f.cfg.actors.U1={dmChannel:'D1',actions:['readOnboarding'],revoked:true};
  assert.equal(await f.run(),false);
  assert.equal(f.calls.length,0);
  f.cfg.actors.U1.revoked=false;
  await f.run();f.now+=1000;
  for(const change of [{user:'U2'},{channel:'D2'},{thread_ts:'22'}])assert.equal(await f.run({...change,text:'When?'}),false);
  assert.equal(await f.run({text:'When?'}),true);
  assert.deepEqual(f.calls.at(-1).previous,['First day']);
  f.now+=3600001;
  assert.equal(await f.run({text:'When?'}),false);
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
      assert.equal(JSON.parse(opts.body).store,false);
      return {ok:true,json:async()=>({choices:[{finish_reason:'stop',message:{content:JSON.stringify({request,sections:[1]})}}]})};
    });
    assert.deepEqual(result,request==='onboarding_question'?[1]:[]);
  }
});
