'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {createHmac} = require('node:crypto');
const {verifySlackRequest} = require('../../src/runtime/source-attestation');
const {privateDelivery} = require('../../src/surfaces/slack/private-delivery');

function setup(channel='D123',thread=null) {
  const direct = channel.startsWith('D');
  const event = {channel,user:'U1',channel_type:direct?'im':'group',ts:'1000.1234',thread_ts:thread,type:'message'};
  const body = {team_id:'T1',event_id:'Ev1',event};
  const timestamp = String(Math.floor(Date.now()/1000)), rawBody = JSON.stringify(body);
  const signature = 'v0='+createHmac('sha256','fixture').update('v0:'+timestamp+':'+rawBody).digest('hex');
  const {attestation} = verifySlackRequest({body,rawBody,timestamp,signature,signingSecret:'fixture'});
  const target = {kind:'slack',channel,requester:'U1',thread_ts:thread || (direct ? null : event.ts)};
  const sent=[], warnings=[];
  const state={members:direct?['U1']:['U1','U2'],revision:'1',approved:false,receipt:{ok:true,ts:'1',channel}};
  const service=privateDelivery({bot:()=> 'UB',audience:async()=>state.members,revision:()=>state.revision,
    send:async(...args)=>{sent.push(args);if(state.fail)throw Error('secret');return state.receipt;},
    approved:()=>state.approved,financial:s=>s.includes('$'),warn:s=>warnings.push(s)});
  return {...service,sent,state,target,warnings,attestation,bindJob:async()=>({origin:await service.bind(target,attestation)})};
}
for(const [channel,thread] of [['D123',null],['D123','900.123'],['G1',null],['C2','900.123']]) {
  test('signed origin survives restart '+channel+' '+thread,async()=>{
    const f=setup(channel,thread);
    const job=JSON.parse(JSON.stringify(await f.bindJob()));
    assert.equal(await f.deliver(job,'result'),true);
    assert.deepEqual(f.sent,[[channel,'result',f.target.thread_ts]]);
  });
}
test('no alternate recipient on rejection, exception or missing receipt',async()=>{
  for(const receipt of [null,{ok:false},{ok:true,ts:'1',channel:'C2'},'throw']){
    const f=setup();const job=await f.bindJob();
    Object.assign(f.state,{receipt,fail:receipt==='throw'});
    assert.equal(await f.deliver(job,'secret'),false);
    assert.deepEqual(f.sent,[['D123','secret',null]]);
    assert.doesNotMatch(JSON.stringify(f.warnings),/secret/);
  }
});
test('reject unbound jobs, signed recipient mismatch, revocation, audience and policy drift',async()=>{
  const f=setup('G123');const job=await f.bindJob();
  await assert.rejects(f.bind(f.target,null));
  await assert.rejects(f.bind({...f.target,requester:'U2'},f.attestation));
  for(const overrides of [{channel:'U1'},{channel:'D1'},{thread_ts:null},{requester:'U2'},{team:'T2'},{kind:'other'},{binding:null}]){
    assert.equal(await f.deliver({origin:{...job.origin,...overrides}},'private'),false);
  }
  for(const members of [[],['U2'],['U1','U2','U3'],null]){
    f.state.members=members;assert.equal(await f.deliver(job,'private'),false);
  }
  f.state.members=['U1','U2'];f.state.revision='2';
  assert.equal(await f.deliver(job,'private'),false);
  assert.equal(await f.deliver({},'private'),false);
  assert.deepEqual(f.sent,[]);
});
test('current financial grants only apply to direct messages and no broadcast mentions',async()=>{
  for(const channel of ['D1','G2']){
    const f=setup(channel);const job=await f.bindJob();
    await f.deliver(job,'$90');f.state.approved=true;
    await f.deliver(job,'<!channel>');await f.deliver(job,'$90');
    assert.match(f.sent[0][1],/withheld/);assert.match(f.sent[1][1],/withheld/);
    assert.equal(f.sent[2][1]==='$90',channel==='D1');
  }
});
