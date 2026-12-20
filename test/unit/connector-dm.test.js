'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const {verifySlackRequest}=require('../../src/runtime/source-attestation');
const {keyFor}=require('../../src/runtime/collaboration-store');
const {authorize,actor,respond}=require('../../src/surfaces/slack/connector-dm');
const {signedActor}=require('../../src/surfaces/slack/drive-pdfs');
const {scopedConversations}=require('../../src/surfaces/slack/scoped-conversation');
const footer='*Sent using* <@UAPP>';
function fixture(fields={},route='knowledge'){
  const at=Date.now(),timestamp=String(Math.floor(at/1000));
  const event={type:'message',channel_type:'im',channel:'D1',user:'U1',app_id:'A1',ts:String(at/1000),
    text:'Who signs off? '+footer,blocks:[{type:'context',block_id:'mcp_attribution_footer',elements:[{text:footer}]}],...fields};
  const body={event,team_id:'T1',event_id:'Ev'},rawBody=JSON.stringify(body);
  const signature='v0='+crypto.createHmac('sha256','secret').update('v0:'+timestamp+':'+rawBody).digest('hex');
  const source=verifySlackRequest({body,rawBody,timestamp,signature,signingSecret:'secret'}).attestation;
  const rows=new Map([[keyFor('connectordm',['T1','U1','D1','A1']),{since:at-500,expires:at+60000}]]);
  const store={read:async k=>rows.get(k),update:async(k,fn)=>{
    const v=fn(rows.get(k));if(v)rows.set(k,v);return {changed:!!v};
  }};
  const sent=[],post=async(o,text)=>{sent.push(text);return {ok:true,ts:'1'};};
  const conversations=scopedConversations({policy:()=>({}),store,scope:()=>({revision:'1',resources:[]}),
    serialize:(_,f)=>f(),post,botId:()=>'B',command:assert.fail,taskIntake:assert.fail,reviewFeedback:assert.fail,
    answer:async({question})=>({text:question,sources:[]})});
  return {at,body,source,store,sent,post,conversations,financial:()=>false,access:{staff:async()=>true},
    briefs:{inbound:async()=>false},social:{plan:async()=>({route})}};
}
test('only the signed user, app, workspace and DM in an active connector grant can read',async()=>{
  const f=fixture();
  const e=await authorize(f.body,f.source,f);
  assert.equal(actor(e),'T1/U1');
  assert.equal(e.text,'Who signs off?');
  assert.equal(actor({...e}),undefined);
  assert.equal(signedActor(e,f.source),null);
  assert.equal(await authorize(f.body,null,f),undefined);
  assert.equal(await authorize(f.body,f.source,f,f.at+61000),undefined);
  for(const fields of [{channel:'D2'},{channel_type:'mpim'},{user:'U2'},{app_id:'A2'},{thread_ts:'1'},
    {bot_id:'B'},{subtype:'bot_message'},{edited:{}},{files:[{id:'F'}]},{ts:'1'}]){
    const x=fixture(fields);
    assert.equal(await authorize(x.body,x.source,x),undefined);
    assert.equal(await authorize({...f.body,event:{...f.body.event,...fields}},f.source,f),undefined);
  }
  f.access.staff=async()=>false;
  assert.equal(await authorize(f.body,f.source,f),undefined);
});
test('an AI-chosen close is an explicit audit outcome without a message or further lookup',async()=>{
  const f=fixture(),event=await authorize(f.body,f.source,f);
  f.social.plan=async()=>({route:'general',quiet:true});
  f.briefs.inbound=assert.fail;
  assert.equal(await respond({...f.body,event},f.source,f),'quiet');
  assert.deepEqual(f.sent,[]);
});
test('connector messages use scoped answers once and never reach action handlers',async t=>{
  const old=process.env.NORA_KNOWLEDGE_ENABLED;
  t.after(()=>{if(old===undefined)delete process.env.NORA_KNOWLEDGE_ENABLED;else process.env.NORA_KNOWLEDGE_ENABLED=old;});
  process.env.NORA_KNOWLEDGE_ENABLED='1';
  for(const route of ['knowledge','new_task','calendar','task_work','browser','recording']){
    const f=fixture({},route),event=await authorize(f.body,f.source,f);
    const run=()=>respond({...f.body,event},f.source,f);
    await Promise.all([run(),run()]);
    assert.equal(f.sent.length,1);
    if(route==='knowledge')assert.equal(f.sent[0],'Who signs off?');
    else assert.match(f.sent[0],/directly in Slack/);
  }
});
