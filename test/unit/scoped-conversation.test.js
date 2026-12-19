'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const os = require('node:os');
const fs = require('node:fs/promises');
const path = require('node:path');
const { slackScope } = require('../../src/runtime/access-context');
const { collaborationStore } = require('../../src/runtime/collaboration-store');
const { scopedConversations } = require('../../src/surfaces/slack/scoped-conversation');
const { verifySlackRequest } = require('../../src/runtime/source-attestation');

function signed(event) {
  const body = { event, team_id:'T',event_id:'e'+event.ts };
  const rawBody = Buffer.from(JSON.stringify(body)), timestamp = Math.floor(Date.now()/1000).toString();
  const signature = 'v0='+crypto.createHmac('sha256','test').update('v0:'+timestamp+':').update(rawBody).digest('hex');
  return [body,verifySlackRequest({ body,rawBody,timestamp,signature,signingSecret:'test' }).attestation];
}
test('scoped feedback rechecks access without opening knowledge or task tools, including untagged channel turns',async t=>{
  const prev=process.env.NORA_FOLLOWUPS_ENABLED;
  t.after(()=>{if(prev===undefined)delete process.env.NORA_FOLLOWUPS_ENABLED;else process.env.NORA_FOLLOWUPS_ENABLED=prev;});
  process.env.NORA_FOLLOWUPS_ENABLED='1';
  const turns=[];
  let revision='one';
  const c=scopedConversations({policy:()=>({workspace:'T'}),scope:()=>revision?{revision}:null,
    store:{read:async()=>null,update:async()=>({changed:true})},serialize:async(_,fn)=>fn(),botId:()=>'B',
    engage:async(_,text)=>turns.push(text),reviewFeedback:async (event,source,allowed)=>{
      assert.equal(allowed(),true);revision+='x';assert.equal(allowed(),false);turns.push(event.ts);
    },taskIntake:async()=>assert.fail('no task execution'),answer:async()=>assert.fail('no knowledge query')});
  const msg={type:'message',user:'U1',channel:'C',channel_type:'channel',text:'Why the extra punctuation?',ts:'10'};
  for(const event of [msg,{...msg,type:'app_mention',ts:'11'},{...msg,channel:'D',channel_type:'im',ts:'12'}]){
    await c.inbound(...signed(event),false,{route:'feedback'});
  }
  revision=null;
  await c.inbound(...signed(msg));
  assert.deepEqual(turns,[msg.text,'11','12']);
});
test('an active meeting lookup supplies a DM topic without copying private evidence or overriding newer work',async()=>{
  const now=Date.now(),event={type:'message',user:'U1',channel:'D1',channel_type:'im',text:'And why?',ts:String(now/1000)};
  const [,source]=signed(event);
  const topic={route:'history',ts:String((now-5000)/1000),expires:now+30000,question:'Private text'};
  const c=scopedConversations({now:()=>now,scope:()=>({revision:'1'}),store:{read:async key=>key.includes('agencytopic')?topic:null}});
  const check=last=>c.routingHistory(event,source,[],last,60000);
  const [hint]=await check(now-8000);
  assert.match(hint.content,/earlier Zoom meeting/);
  assert.doesNotMatch(hint.content,/Private text/);
  assert.deepEqual(await check(now-10),[]);
  topic.expires=now;
  assert.deepEqual(await check(now-8000),[]);
});
test('only a fresh, signed and still authorized wiki DM can inform the next routing decision',async()=>{
  const now=Date.now(),event={type:'message',user:'U1',channel:'D1',channel_type:'im',text:'What sets them apart?',ts:'30.1'};
  const [,source]=signed(event);
  const prior={question:'What is Acme known for?',answer:'Pottery.',user:'U1',sources:[['w','products.md']],ts:'29.1'};
  const row={last:now-5000,expires:now+10000,revision:'1',turns:[prior]};
  let saved=row,grant={revision:'1',resources:['w']};
  const c=scopedConversations({now:()=>now,scope:()=>grant,store:{read:async key=>{
    assert.equal(key,require('../../src/runtime/collaboration-store').keyFor('conversation',['T','D1','U1']));
    return saved;
  }}});
  const current=[{role:'user',content:'Newer turn.'}];
  const check=(e=event,last=now-10000)=>c.routingHistory(e,source,current,last,60000);
  assert.deepEqual(await check(),[{role:'user',content:prior.question},{role:'assistant',content:'Pottery.'}]);
  const recent={...prior,ts:String((now-4000)/1000)};
  const earlier={...recent,question:'What does Acme make?',ts:String((now-6000)/1000)};
  saved={...row,turns:[earlier,recent]};
  const incoming={...event,ts:String(now/1000)};
  const verify=()=>c.routingHistory(incoming,signed(incoming)[1],current,now-10000,60000);
  assert.equal((await verify()).length,4);
  earlier.sources=[['other','page']];
  assert.equal((await verify()).length,2);
  saved=row;
  assert.deepEqual(await check(event,now),current);
  assert.deepEqual(await check({...event,thread_ts:'2.1'}),[]);
  assert.deepEqual(await check({...event,user:'U2'}),current);
  for(const change of [{revision:'2'},{expires:now},{last:now-3600000},{turns:[{...prior,user:'U2'}]},
    {turns:[{...prior,ts:'31.1'}]},{turns:[{...prior,thread:'2.2'}]}]){
    saved={...row,...change};assert.deepEqual(await check(),current);
  }
  saved=row;grant.resources=[];
  assert.deepEqual(await check(),current);
});
test('DMs and mentioned threads resume after restart, with no cross-thread or revoked history', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(),'nora-slack-check-'));
  t.after(()=>fs.rm(directory,{force:true,recursive:true}));
  const previous = [process.env.NORA_KNOWLEDGE_ENABLED,process.env.NORA_FOLLOWUPS_ENABLED];
  process.env.NORA_KNOWLEDGE_ENABLED = process.env.NORA_FOLLOWUPS_ENABLED = '1';
  t.after(()=>['NORA_KNOWLEDGE_ENABLED','NORA_FOLLOWUPS_ENABLED'].forEach((k,i)=>previous[i]===undefined?delete process.env[k]:process.env[k]=previous[i]));
  const cfg={ workspace:'T',version:1,actors:{ A:{resources:['S']}, B:{resources:['S']} }, channels:{ C:{resources:['S']} }, resources:{S:{type:'wiki'}} };
  const answers=[],posts=[],commands=[];
  const make = () => scopedConversations({ policy:()=>cfg,scope:o=>slackScope(cfg,o),
    store:collaborationStore({directory,postgres:()=>false}),serialize:(_key,f)=>f(),botId:()=>'BOT',engage:async()=>true,
    command:async(...args)=>commands.push(args), post:async(...args)=>{ posts.push(args);return {ok:true,ts:'ok'}; },
    answer:async ({history,question})=>{answers.push({history,question});return {text:'Documented answer',sources:[]};} });
  const base={user:'A',channel:'C',channel_type:'channel',type:'message'};
  let handler=make();
  const send=(e,appraisal)=>handler.inbound(...signed({...base,...e}),false,appraisal);
  await send({text:'unrelated',ts:'1'});
  await send({type:'app_mention',text:'<@BOT> How does approval work?',ts:'2'});
  handler=make();
  await send({user:'B',text:'Why?',ts:'3',thread_ts:'2'});
  assert.equal(answers.length,2);
  assert.equal(answers[1].history.at(-1).question,'How does approval work?');
  await send({user:'B',text:'Why?',ts:'3',thread_ts:'2'});
  await send({type:'app_mention',text:'<@BOT> second project',ts:'4'});
  assert.equal(answers.at(-1).history.length,0);
  cfg.actors.B.revoked=true;
  await send({user:'B',text:'more?',thread_ts:'2',ts:'5'});
  assert.equal(answers.length,3);
  await send({channel:'D',channel_type:'im',text:'Hi',ts:'6'});
  await send({channel:'D',channel_type:'im',text:'Who approves?',ts:'7'});
  assert.equal(answers.at(-1).history.at(-1).question,'Hi');
  await send({channel:'D',channel_type:'im',text:"let's talk",ts:'8'},{route:'meet_now'});
  assert.equal(commands.length,1);
  assert.equal(commands[0][0].direct,true);
  await send({user:'B',channel:'D2',channel_type:'im',text:'secret?',ts:'9'});
  assert.match(posts.at(-1)[1],/binding/);
});
