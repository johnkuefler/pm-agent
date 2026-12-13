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
