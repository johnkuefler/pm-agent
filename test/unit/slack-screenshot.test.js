'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createHmac}=require('node:crypto');
const {mkdtemp,writeFile,readdir,rmdir}=require('node:fs/promises');
const {join}=require('node:path');
const {tmpdir}=require('node:os');
const {screenshot,rememberImage}=require('../../src/surfaces/slack/screenshot');
const {verifySlackRequest}=require('../../src/runtime/source-attestation');
const {inspect,revise}=require('../../src/surfaces/slack/private-review');
process.env.TEAMWORK_BASE_URL='https://test.teamwork.com';

async function fixture(t){
  const directory=await mkdtemp(join(tmpdir(),'nora-shot-'));
  const bytes=Buffer.from('89504e470d0a1a0a','hex');
  await writeFile(join(directory,'123__shot.png'),bytes);
  t.after(async()=>{assert.deepEqual(await readdir(directory),[]);await rmdir(directory);});
  const event={type:'message',subtype:'file_share',channel_type:'im',channel:'D1',user:'U1',ts:'1700000200.001',
    text:'looks like you have access from my end',files:[{id:'F1'}]};
  const body={team_id:'T',event_id:'Ev',event},rawBody=JSON.stringify(body),timestamp=String(Math.floor(Date.now()/1000));
  const signature='v0='+createHmac('sha256','fixture').update('v0:'+timestamp+':'+rawBody).digest('hex');
  const {attestation:source}=verifySlackRequest({body,rawBody,timestamp,signature,signingSecret:'fixture'});
  const row={channel_type:'im',channel_id:'D1',thread_ts:null,user_id:'U1',inbound_ts:'1700000100.001',
    inbound_text:'Still unchanged <https://test.teamwork.com/app/projects/123/tasks/table|Link>'};
  const calls=[],reads=[];
  const opts={event,source,directory,files:[{inbox_id:'123',filename:'shot.png',mimetype:'image/png',size:bytes.length,slack_file_id:'F1'}],
    failed:[],history:async()=>[row,...[{user_id:'U2'},{thread_ts:'1.0'},{channel_id:'D2'},
      {inbound_ts:'1700000300.001'},{inbound_ts:'1699900000.0'},{inbound_text:'Confirm rollover a123b456c789'}]
      .map(props=>({...row,inbound_text:'private',...props}))],
    bind:async()=>({requester:'U1',team:'T'}),authorized:async()=>true,financial:s=>s.includes('$'),approved:()=>false,
    access:{verifiedStaff:async()=>[{person:{id:7}}]},
    get:async path=>{reads.push(path);return {people:[{id:7}],project:{id:123}};},
    analyze:async payload=>{calls.push(payload);return {text:'It shows project admin access.',checkProject:true,answered:false};}};
  return {opts,calls,reads};
}
test('a screenshot continues the same private conversation and proves access by live read only',async t=>{
  const {opts,calls,reads}=await fixture(t);
  const result=await screenshot(opts);
  assert.deepEqual(calls[0].data.earlier,['Still unchanged [Teamwork project link]']);
  assert.match(calls[0].image[0],/^data:image\/png;base64,/);
  assert.deepEqual(reads,['/projects/123/people/7.json','/projects/api/v3/projects/123.json']);
  assert.match(result.text,/verified that I can read/);
  assert.equal(result.answered,false);
});
for(const [label,mutate] of Object.entries({
  wrongFile:o=>o.files[0].slack_file_id='F9',changedText:o=>o.event.text='changed',wrongUser:o=>o.event.user='U2',
  partial:o=>o.failed.push({}),wrongBytes:o=>o.files[0].mimetype='image/jpeg',revoked:o=>o.authorized=async()=>false
}))test('no image leaves on '+label,async t=>{
  const {opts,calls}=await fixture(t);mutate(opts);
  assert.ok(!(await screenshot(opts)).answered);assert.equal(calls.length,0);
});
test('authority is rechecked before returning the answer',async t=>{
  const {opts}=await fixture(t);let count=0;
  opts.authorized=async()=>++count===1;
  assert.doesNotMatch((await screenshot(opts)).text,/admin|I can read/);
  assert.equal(count,2);
});
test('a screen never supplies the project ID or grants a project permission',async t=>{
  const {opts,reads}=await fixture(t);opts.history=async()=>[];
  assert.match((await screenshot(opts)).text,/couldn’t confirm/);
  assert.deepEqual(reads,[]);
});
test('only the delivered caption and answer can carry into the same DM',async t=>{
  const {opts}=await fixture(t);
  opts.analyze=async()=>({text:'The role is shown as active.',answered:true});
  const review=await screenshot(opts);
  assert.equal(review.answered,true);
  const now=Number(opts.event.ts)*1000+5000;
  const sessions={'dm:D1':[{role:'user',content:'stale'}]},touched={'dm:D1':now-100000};
  rememberImage(review,{...opts.event,thread_ts:'123.4'},sessions,touched,60000,now);
  assert.equal(sessions['dm:D1'].length,1);
  rememberImage(review,opts.event,sessions,touched,60000,now);
  assert.deepEqual(sessions['dm:D1'].map(t=>t.content),['[Screenshot] '+opts.event.text,review.text]);
  rememberImage(review,opts.event,sessions,touched,60000,now);
  assert.equal(sessions['dm:D1'].length,2);
});
for(const reply of ['I created a project.','The fee is $500.','<@U2>','token secret',null]){
  test('unsafe or unavailable analysis leaves an unresolved result '+reply,async t=>{
    const {opts}=await fixture(t);
    opts.analyze=async()=>{if(!reply)throw Error('timeout');return {text:reply,answered:true};};
    const result=await screenshot(opts);
    assert.match(result.text,/smaller crop/);assert.ok(!result.answered);
  });
}
test('vision has no tools and no provider-side storage',async()=>{
  let request;
  const result=await inspect({instructions:'read',data:{},properties:{},image:['data:image/png;base64,AA=='],post:async(_,o)=>{
    request=JSON.parse(o.body);return {ok:true,json:async()=>({choices:[{finish_reason:'stop',message:{content:'{}'}}]})};
  }});
  assert.deepEqual(result,{});
  assert.equal(request.store,false);assert.equal(request.tools,undefined);
  assert.equal(request.messages[1].content[1].type,'image_url');
});
test('a revision cannot add operations, amounts, or dates',()=>{
  const input={project_id:9,monthly_usd:600,start_date:'2027-01-01'};
  for(const text of ['no numbers','14500','-4500','4500.99','4500x']){
    assert.equal(revise(input,{monthly:4500,omit:[]},text),null);
  }
  assert.deepEqual(revise(input,{monthly:4500,omit:[],project_id:3,move_task_ids:[9]},'$4,500'),{...input,monthly_usd:4500});
});
