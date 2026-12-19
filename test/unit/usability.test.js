'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {createHmac} = require('node:crypto');
const {verifySlackRequest} = require('../../src/runtime/source-attestation');
const {workingMemory} = require('../../src/surfaces/slack/working-memory');
const {agencyDelivery,briefIntent,taskPointers} = require('../../src/runtime/brain/agency-delivery');
const {interactionQuality,reportKey,assess} = require('../../src/runtime/interaction-quality');

function memory() {
  const data = new Map();
  return { read:async k=>data.get(k),scan:async k=>[...data].filter(([id])=>id.startsWith('collab:'+k+':')).map(([,value])=>({value})),
    update:async (key,fn)=>{
      const v=fn(structuredClone(data.get(key)));
      if (v) data.set(key,v);
      return {changed:!!v,value:data.get(key)};
    }};
}
let seq=0;
function signed(text,user='U1',thread_ts) {
  const event={channel_type:'im',type:'message',channel:'D1',user,thread_ts,text,ts:String(++seq)};
  const body={event,team_id:'T1',event_id:'E'+seq};
  const timestamp=String(Math.floor(Date.now()/1000)), rawBody=JSON.stringify(body);
  const signature='v0='+createHmac('sha256','fixture').update('v0:'+timestamp+':'+rawBody).digest('hex');
  const {attestation}=verifySlackRequest({body,rawBody,timestamp,signature,signingSecret:'fixture'});
  return {body,event,attestation};
}

test('explicit preferences work across conversations, can be changed and erased, and never follow another user',async()=>{
  const store=memory();
  let allowed=true;
  const build=()=>workingMemory({store,financial:s=>s.includes('$'),access:{staff:async()=>allowed}});
  let agent=build();
  const ask=async(text,user)=>{
    const {event,attestation}=signed(text,user);
    const answer=await agent.prepare(event,attestation);
    return answer || agent.prompt(attestation);
  };
  assert.match(await ask('I prefer bullet points'),/bullets/);
  assert.match(await ask('Keep your replies short'),/concise/);
  assert.match(await ask('Remember my email checklist: Write copy, Design, Review'),/Write copy/);
  agent=build();
  assert.match(await ask('Set up the usual email tasks'),/short bullets.*Write copy/);
  assert.doesNotMatch(await ask('Set up the usual email tasks','U2'),/Write copy|short bullets/);
  assert.match(await ask('I prefer detailed answers'),/detailed/);
  assert.match(await ask('Forget my email checklist'),/detailed/);
  assert.doesNotMatch(await ask('show my preferences'),/Write copy/);
  assert.match(await ask('Save my web checklist: Review $500'),/without financial/);
  allowed=false;
  assert.match(await ask('Show my preferences'),/verify/);
  assert.doesNotMatch(await ask('Summarize this'),/short bullets/);
  allowed=true;
  assert.match(await ask('Reset my preferences'),/Cleared/);
  assert.match(await ask('Show my preferences'),/no saved/);
  const {event,attestation}=signed('I prefer bullets');
  for (const bad of [{user:'U2'},{channel_type:'mpim'},{bot_id:'B'},{text:'I prefer short answers'}])
    assert.equal(await agent.prepare({...event,...bad},attestation),null);
  assert.match(await ask('Show my preferences'),/no saved/);
});

test('verified task goals and corrections survive a restart but never become approval for a different task',async()=>{
  const store=memory();
  const build=()=>workingMemory({store,access:{staff:async()=>true},financial:s=>s.includes('$')});
  async function reply(text,ids,decision){
    const agent=build(),{event,attestation}=signed(text);
    await agent.prepare(event,attestation);
    const result=agent.prompt(attestation,decision);
    await agent.remember(attestation,ids,decision);
    return result;
  }
  const follow={route:'followup'};
  await reply('Prepare the handoff by Monday',['33']);
  await reply('Actually Tuesday',['33'],{event:'repair'});
  const status=await reply('Where are we?',[],follow);
  assert.match(status,/never approval.*handoff.*Tuesday/);
  assert.match(await reply('Who owns it?',[],follow),/Tuesday/);
  await reply('New job $35',['50']);
  assert.doesNotMatch(await reply('Which one?',[],follow),/Tuesday|35/);
});
test('task corrections retain ordered IDs only for the same DM, thread and staff member',async()=>{
  const agent=workingMemory({store:memory(),access:{staff:async()=>true},financial:()=>false});
  const start=signed('Create two tasks');
  await agent.prepare(start.event,start.attestation);
  await agent.remember(start.attestation,['31','32','invalid']);
  for (const [user,thread,expected] of [['U1',undefined,true],['U1','123',false],['U2',undefined,false]]) {
    const {event,attestation}=signed('Actually, make the second one Monday',user,thread);
    await agent.prepare(event,attestation);
    const prompt=agent.prompt(attestation,{event:'repair'});
    assert.equal(prompt.includes('31, 32'),expected);
    assert.match(prompt,/Correct only/);
    assert.doesNotMatch(prompt,/invalid/);
  }
});
test('Slack and voice follow-ups reread only the selected project and task, checking audience again',async()=>{
  const client={id:'c',name:'Example'};
  const records=[{type:'teamwork',key:'12',url:'https://example.test/app/projects/12',title:'Team'}];
  const sources=['1','2'].map(id=>({resource:'agency:teamwork:12',documentId:'12',title:'Review',url:'https://example.test/app/tasks/'+id}));
  const prior={tasks:taskPointers(sources),question:"What's due next?",urls:sources.map(s=>s.url)};
  const briefs={read:async()=>({sections:records}),currentSections:async (pages,_,signal,q,pointer)=>{
    assert.equal(pointer.id,'2');
    return pages.map(s=>({...s,matches:[{id:'2',name:'Review',owners:'Bea',date:'2026-12-15'},{id:'1',name:'Review',owners:'Pat'}]}));
  }};
  const delivery=agencyDelivery({briefs,financial:()=>false});
  const staff=async()=>({staff:true});
  const denied=async()=>({staff:false});
  const ask=(q,audience=staff)=>delivery.respond(q,client,audience,undefined,prior,{detail:'owner'});
  assert.equal((await ask('Who owns that?')).clarify,true);
  assert.ok(briefIntent({route:'followup',detail:'due'},prior).asking);
  assert.equal(briefIntent({route:'task_work'},prior).asking,false);
  const answer=await ask('The second one.');
  assert.match(answer.text,/Bea/);
  assert.doesNotMatch(answer.text,/Pat/);
  assert.equal(answer.sources[0].url,sources[1].url);
  let reads=0;
  assert.deepEqual((await ask('The second one.',()=>++reads===1?staff():denied())).sources,[]);
  assert.deepEqual((await ask('The second one.',denied)).sources,[]);
});

test('a named client correction keeps the deadline question but drops the previous task and audience',async t=>{

  const {inferredTiming}=require('../../src/runtime/brain/agency-summary');
  assert.equal(inferredTiming('Active work as of 12 December 2026.'),true);
  assert.equal(inferredTiming('Due 12 December 2026.'),false);
  assert.equal(briefIntent({route:'followup',detail:'correction'}).asking,false);
  assert.equal(briefIntent({route:'followup',detail:'correction'},{detail:'deadline'}).detail,'deadline');
  assert.equal(briefIntent({route:'task_work'},{detail:'deadline'}).asking,false);
  for(const flag of ['NORA_AGENCY_BRIEFS','NORA_KNOWLEDGE_ENABLED']){
    const old=process.env[flag];
    t.after(()=>{if(old===undefined)delete process.env[flag];else process.env[flag]=old;});
    process.env[flag]='1';
  }
  let staff=true;
  const replies=[];
  const service=agencyDelivery({store:memory(),workspace:()=>'T1',botId:()=>'N1',financial:()=>false,
    serialize:(_,fn)=>fn(),access:{slackAudience:async()=>staff?['U1']:[]},slackScopeNow:()=>null,
    post:async(_,text)=>{replies.push(text);return {ok:true};},
    briefs:{warm:async()=>{},client:q=>['Alpha','Bravo'].map((name,i)=>({name,id:String(i+1)})).find(c=>q.includes(c.name)),
      read:async id=>({sections:[{type:'teamwork',key:id,title:'Project',url:'https://example.test/app/projects/'+id}]}),
      currentSections:async(pages,client,signal,q,pointer,detail)=>{
        assert.equal(pointer,null);
        assert.equal(detail,'deadline');
        return pages.map(p=>({...p,nextDue:{id:client.id,name:client.name+' review',date:'2026-12-14'}}));
      }}});
  const ask=async q=>{const {body,attestation}=signed(q);
    await require('../helpers/appraised')(body.event,replies.length?'followup':'brief',replies.length?'correction':'deadline');
    assert.ok(await service.inbound(body,attestation));return replies.at(-1);};
  assert.match(await ask('What’s due next for Alpha?'),/Alpha review is due/);
  const second=await ask('Actually, I meant Bravo');
  assert.match(second,/Bravo review is due.*tasks\/2/s);
  assert.doesNotMatch(second,/Alpha/);
  staff=false;
  assert.match(await ask('No, I meant Alpha'),/can’t share/);
});

test('quality report scores evidence conservatively and never returns names, content or account IDs',async t=>{
  const old=process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY='test';
  t.after(()=>{if(old)process.env.ANTHROPIC_API_KEY=old;else delete process.env.ANTHROPIC_API_KEY;});
  const store=memory();
  const row={interaction_id:'secret-id',channel_id:'D-private',user_id:'private-user',response_kind:'message',
    inbound_text:'What is the next step?',response_text:'Please check the brief.',handling_status:'delivered',
    received_at:'2026-12-11T18:00:04Z',responded_at:'2026-12-11T18:00:06Z'};
  const db={listSlackConversationAudit:async()=>[{...row,response_text:'token abc123'},row],
    updateSlackConversationAudit:async(id,patch)=>assert.equal(patch.metadata.assessment.accurate,'unknown')};
  const review=async sample=>{
    assert.equal(sample.answer,row.response_text);
    return assess(sample,undefined,async()=>({data:{content:[{type:'text',text:JSON.stringify({
      understood:'yes',completed:'unknown',accurate:'unknown',necessaryQuestions:'yes',natural:'yes',
      respectedPermissions:'unknown',extra:'private-user'})}]}}));
  };
  const checker=interactionQuality({db,store,financial:()=>false,review});
  await checker.recordVoice({turns:3,yields:1,extendedPauses:1});
  await checker.tick();
  const summary=await store.read(reportKey);
  assert.equal(summary.slack.counts.repeated,1);
  assert.equal(summary.slack.medianMs,2000);
  assert.equal(summary.slack.reviews.accurate.unknown,1);
  assert.equal(summary.zoom.turns,3);
  assert.doesNotMatch(JSON.stringify(summary),/secret|private|check the brief|abc123/);
});
