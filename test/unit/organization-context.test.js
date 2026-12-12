'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createHmac}=require('node:crypto');
const {verifySlackRequest}=require('../../src/runtime/source-attestation');
const {privateContext,noteKey}=require('../../src/runtime/brain/organization-context');
const {answerKnowledge}=require('../../src/runtime/knowledge-answer');
const {plan}=require('../../src/runtime/brain/social/policy');
const {scopedConversations}=require('../../src/surfaces/slack/scoped-conversation');
const {slackConversationPolicy}=require('../../src/surfaces/slack/conversation-policy');
const {voiceLookup}=require('../../src/surfaces/meeting/live-lookup');

const origin={team:'T',user:'U',channel:'D1',direct:true};
const cfg={workspace:'T',actors:{U:{dmChannel:'D1'}}};
const policy=()=>cfg;
const scope={revision:'r',resources:['docs','tasks'],catalog:{docs:{type:'confluence',title:'Handbook'},
  tasks:{type:'teamwork',title:'Unrelated client'},other:{type:'confluence',title:'Other site'}}};
const question='Are we ready for Oak Studio to come on board?';
const appraisal=plan({move:'work',workload:'team_onboarding',focus:'current'});
const financial=s=>s.includes('finance');
const record={topic:'Oak Studio',context:'Private update',at:100,expires:900,revision:'r',version:1};
const response=(answer,citations=[])=>({data:{content:[{type:'text',text:JSON.stringify({answer,citations,kind:'advice'})}]}});
function memory() {
  const map=new Map([[noteKey(origin),record]]);
  return {map,read:async k=>map.get(k),update:async(k,fn)=>{
    const v=fn(map.get(k));if(v)map.set(k,v);
    return {changed:!!v,value:map.get(k)};
  }};
}

test('a private relationship update is confined to the same active verified DM, topic and policy',async()=>{
  const store=memory();
  const resolve=opts=>privateContext({origin,store,policy,financial,revision:'r',now:()=>500,...opts});
  assert.equal((await resolve()(question)).context,'Private update');
  assert.equal(await resolve()('How is another team?'),null);
  assert.equal((await resolve()('What first?',{organization:true,question,at:200})).version,1);
  assert.equal(await resolve()('What first?',{organization:true,question,at:-4000000}),null);
  for (const change of [{direct:false},{thread:'1.2'},{channel:'D2'},{user:'X'},{team:'T2'}]) {
    const read=resolve({origin:{...origin,...change}});
    assert.ok(!read||!await read(question));
  }
  for (const change of [{now:()=>901},{revision:'other'},{financial:()=>true},
    {policy:()=>({...cfg,actors:{U:{dmChannel:'D1',revoked:true}}})}])assert.equal(await resolve(change)(question),null);
});

test('agency answers re-read authorized orientation guidance without importing client history or exposing private context to tools',async()=>{
  assert.equal(slackConversationPolicy(appraisal).attachLiveTools,false);
  const reads=[];
  const result=await answerKnowledge({scopeNow:()=>scope,question,appraisal,financial,
    organizationNote:async()=>({...record,asOf:'2026-12-01'}),history:[{question:'Unrelated client',sources:[['tasks','record']]}],
    internalContext:{find:()=>[['docs','42'],['other','x'],['tasks','record'],['docs','7']]},
    lookup:async(_s,args)=>{reads.push(args);return {...args,source:'confluence',title:'Oak Studio orientation',
      updated:args.documentId==='42'?'2026-12-10':'2025-11-10',content:args.documentId==='42'?'Appoint a buddy.':'Old assignments'};},
    post:async(_url,payload)=>{
      assert.equal(payload.tools,undefined);
      assert.doesNotMatch(JSON.stringify(payload.messages),/Unrelated client|Other site|Old assignments/);
      assert.match(JSON.stringify(payload.messages),/Private update/);
      return response('I would start with a buddy.',[1]);
    }});
  assert.deepEqual(reads,[{resource:'docs',documentId:'42'},{resource:'docs',documentId:'7'}]);
  assert.equal(result.sources.length,1);
  assert.equal(result.organization,true);
});

test('Zoom reuses turn appraisal without waiting, private notes or unrelated client reads',async()=>{
  const store=memory(),sent=[];
  const live=voiceLookup({store,bot:'b',scopeNow:()=>scope,available:()=>true,logger:{},
    appraisal:()=>({move:'onboard'}),send:e=>sent.push(e),references:async()=>{},
    answer:opts=>answerKnowledge({...opts,financial,organizationNote:assert.fail,lookup:assert.fail,
      post:async(_url,payload)=>{
        assert.match(payload.system,/incoming teammates/);
        assert.doesNotMatch(JSON.stringify(payload.messages),/Unrelated client|Private update/);
        return response('I would check that everyone has someone to call.');
      }})});
  live.hear({type:'session.input_transcript.delta',delta:question,start_ms:0,end_ms:500});
  await live.delegate({delegation:{target:'client',id:'ask'}});
  assert.ok(sent.some(e=>e.content?.includes('someone to call')));
});

test('verified Slack delivery rechecks the private update and never copies it to conversation memory',async t=>{
  const previous=process.env.NORA_KNOWLEDGE_ENABLED;
  process.env.NORA_KNOWLEDGE_ENABLED='1';
  t.after(()=>{if(previous)process.env.NORA_KNOWLEDGE_ENABLED=previous;else delete process.env.NORA_KNOWLEDGE_ENABLED;});
  const body={event:{text:question,type:'message',channel:'D1',channel_type:'im',user:'U',ts:'123.1'},team_id:'T',event_id:'Ev1'};
  const rawBody=JSON.stringify(body),timestamp=String(Math.floor(Date.now()/1000));
  const signature='v0='+createHmac('sha256','test').update('v0:'+timestamp+':'+rawBody).digest('hex');
  const proof=verifySlackRequest({body,rawBody,timestamp,signature,signingSecret:'test'}).attestation;
  for (const revoke of [true,false]) {
    const store=memory(),posted=[];
    const api=scopedConversations({policy,scope:()=>scope,store,serialize:(_,fn)=>fn(),botId:()=>'',financial,
      now:()=>500,taskIntake:assert.fail,post:async(o,msg)=>{posted.push(msg);return {ok:true};},
      answer:async options=>{
        const data=await options.organizationNote();
        if(revoke)store.map.delete(noteKey(origin));
        return {text:data.context,organization:true,sources:[]};
      }});
    await api.inbound(body,proof,false,appraisal);
    await api.inbound(body,proof,false,appraisal);
    assert.deepEqual(posted,revoke?[]:['Private update']);
    store.map.delete(noteKey(origin));
    assert.doesNotMatch(JSON.stringify([...store.map]),/Private update/);
  }
});

test('scoped recall uses the preceding speaker statement without loading older project records',async()=>{
  const result=await answerKnowledge({scopeNow:()=>scope,financial,question:'And what is still pending?',
    appraisal:plan({move:'recall',workload:'speaker_statement',focus:'last'}),lookup:assert.fail,
    history:[{question:'Unrelated client'},{question:'Design is on hold.',sources:[]}],
    post:async(_url,payload)=>{
      assert.match(JSON.stringify(payload.messages),/Design is on hold/);
      assert.doesNotMatch(JSON.stringify(payload.messages),/Unrelated client/);
      assert.equal(payload.tools,undefined);
      return response('Design.');
    }});
  assert.equal(result.text,'Design.');
});
