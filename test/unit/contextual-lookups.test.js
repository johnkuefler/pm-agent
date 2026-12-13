'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {voiceLookup}=require('../../src/surfaces/meeting/live-lookup');
const {answerKnowledge}=require('../../src/runtime/knowledge-answer');
const {createMeetingAppraisal}=require('../../src/runtime/brain/meeting-appraisal');
const {setTimeout:delay}=require('node:timers/promises');

function fixture(){
  const catalog={
    work:{type:'fleet',title:'Latest run',clientName:'Oak'},
    wiki:{type:'wiki',title:'Oak notes',clientName:'Oak',briefingPages:['index.md']},
    guide:{type:'confluence',title:'Agency kickoff',pageId:'1'}
  };
  const state={revision:'start',resources:Object.keys(catalog),catalog};
  const reads=[],messages=[],sent=[];
  const lookup=async(_,args)=>{
    reads.push(args);
    if(args.search){
      if(state.revoke)state.revision='changed';
      return ['index.md','AGENTS.md','release.md'].map(documentId=>({documentId}));
    }
    const content={'record':'A form issue blocked launch.','index.md':'Read the release checklist for the resolution.',
      'release.md':'The form was fixed. Morgan checks the confirmation on Friday.'}[args.documentId];
    return {...args,source:catalog[args.resource].type,title:args.documentId,content,url:'https://example.org/'+args.documentId};
  };
  const post=async(_,body)=>{
    messages.push(JSON.parse(body.messages.at(-1).content));
    const result=messages.length===1?
      {search:'release checklist',kind:'unavailable',answer:'I will check.',citations:[]}:
      {kind:'fact',answer:'Morgan checks the confirmation on Friday.',citations:[1,3]};
    return {data:{content:[{type:'text',text:JSON.stringify(result)}]}};
  };
  const base={scopeNow:()=>state,lookup,financial:()=>false,post};
  const bridge=voiceLookup({bot:'qa',store:{update:async()=>({changed:true})},references:async()=>{},
    scopeNow:base.scopeNow,appraisal:()=>state.decision,resolve:()=>state.resolve?.(),
    send:event=>{if(event.type==='session.commentary.append')sent.push(event.content);},
    direct:true,available:()=>true,logger:{},settleMs:5,answer:options=>answerKnowledge({...options,...base})});
  const hear=(delta,start_ms=0)=>bridge.hear({type:'session.input_transcript.delta',delta,start_ms,end_ms:start_ms+500});
  const delegate=id=>bridge.delegate({delegation:{id,target:'client'}});
  return {state,reads,bridge,hear,delegate,sent,messages,base};
}
test('a roundup follows a wiki lead in the first turn and rechecks the same evidence for a citation',async()=>{
  const f=fixture();
  f.state.decision={move:'work',route:'roundup',detail:'overview'};
  f.hear('Bring me up to speed.');
  await f.delegate('one');
  assert.deepEqual(f.sent,['Morgan checks the confirmation on Friday.']);
  assert.equal(f.messages[0].recentPages[0].resource,'work');
  assert.deepEqual(f.messages[0].supportingPages,[]);
  assert.equal(f.messages[1].additionalPages.at(-1).documentId,'release.md');
  assert.equal(f.reads.filter(a=>a.search).length,1);
  assert.ok(f.reads.every(a=>a.resource!=='guide' && a.documentId!=='AGENTS.md'));
  f.bridge.delivered({delta:f.sent[0]});
  assert.equal(f.bridge.context().lastReply,f.sent[0]);
  f.state.decision={move:'work',route:'followup',detail:'citation',sources:[]};
  f.hear('And your evidence?',4000);
  await f.delegate('two');
  assert.equal(f.reads.filter(a=>a.documentId==='release.md').length,2);
  assert.match(f.sent[1],/Oak notes/);
  f.state.revision='other';
  assert.equal(f.bridge.context().lastReply,undefined);
  assert.equal(f.bridge.context().previousQuestion,undefined);
});
test('a changed audience during wiki expansion blocks page reads and delivery',async()=>{
  const f=fixture();
  f.state.revoke=true;
  f.state.decision={route:'roundup',move:'work'};
  f.hear('Anything to share?');
  await f.delegate('one');
  assert.deepEqual(f.sent,[]);
  assert.ok(!f.reads.some(a=>a.documentId==='release.md'));
});
test('a second update stays primary during verification even when another wiki page loads first',async()=>{
  const f=fixture();
  let attempts=0;
  const result=await answerKnowledge({...f.base,spoken:true,roundup:true,
    history:[{roundup:true,sources:[['work','record']],question:'Another update?',answer:'A form issue blocked launch.'}],
    question:'Would you double check?',decision:{route:'followup',detail:'verify'},
    post:async(_,body)=>{
      const input=JSON.parse(body.messages[0].content);
      assert.deepEqual(input.recentPages.map(p=>p.resource),['work']);
      assert.equal(input.supportingPages[0].resource,'wiki');
      const answer=attempts++ ? {answer:'A form issue blocked launch.',citations:[1]} :
        {answer:'An unrelated checklist exists.',citations:[2]};
      return {data:{content:[{type:'text',text:JSON.stringify({...answer,kind:'fact'})}]}};
    }});
  assert.equal(attempts,2);
  assert.equal(result.sources[0].resource,'work');
  assert.match(result.text,/form issue/);
});
test('a social turn or an unclassified caption cannot start a lookup by mentioning a system',async()=>{
  const f=fixture();
  f.hear('Look it up in our Confluence.');
  await delay(15);
  f.state.decision={route:'general',move:'chat'};
  f.bridge.classified(f.state.decision);
  await delay(15);
  assert.deepEqual(f.reads,[]);
  assert.deepEqual(f.sent,[]);
});
test('a provider delegation and the end of speech share a single in-flight decision',async()=>{
  let count=0;
  const app=createMeetingAppraisal({available:()=>true,publish:()=>{},settleMs:1,classify:async()=>{
    count++;
    await delay(15);
    return {move:'work',event:'routine',focus:'current',initiative:false,issueIndex:-1,route:'roundup'};
  }});
  app.hear({delta:'Any news?',start_ms:0,end_ms:900});
  const [a,b]=await Promise.all([app.resolve(),app.resolve()]);
  assert.equal(a.route,'roundup');
  assert.equal(b,a);
  assert.equal(count,1);
  app.reset();
});
test('a superseded voice decision cannot deliver or read a page',async()=>{
  const f=fixture();
  let finish;
  f.state.resolve=()=>new Promise(resolve=>{finish=resolve;});
  f.hear('Anything happening?');
  const pending=f.delegate('one');
  f.hear('Never mind.',4000);
  finish({route:'roundup',move:'work'});
  await pending;
  assert.deepEqual(f.sent,[]);
  assert.deepEqual(f.reads,[]);
});
