'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {feedbackService}=require('../../src/surfaces/slack/self-review');
const {report}=require('../../src/runtime/interaction-quality');
const request={user:'U',channel:'C',ts:'100',bot:'B',message:'Why the odd ending?',
  visible:[{user:'U',text:'What time is it?',ts:'96'},{user:'B',text:'Late.}',ts:'98'}]};
const row={channel_id:'C',user_id:'U',inbound_ts:'96',response_slack_timestamps:['98'],handling_status:'delivered',
  received_at:'2026-01-01T00:00:00Z',responded_at:'2026-01-01T00:00:02Z',error:'internal',
  inbound_text:'internal',response_text:'internal',metadata:{release:'build-a',assessment:{natural:'no',hint:'internal'},
    quality:{verifiedTasks:1,blockedClaim:true,unverifiedTasks:true,description:'internal'}}};
const answer={category:'presentation',line:'I see that extra character. My formatter removes it from this example now.'};
function example({rows=[row],result=answer,stop='end_turn', ...override}={}){
  const calls=[],queries=[];
  const service=feedbackService({financial:text=>text.includes('$'),capabilities:only=>only?['Allowed capabilities']:'unrelated prompt',build:'build-b',
    historyRows:async q=>{queries.push(q);return rows;},post:async(_,body)=>{
      calls.push(body);
      return {data:{stop_reason:stop,content:[{type:'text',text:JSON.stringify(result)}]}};
    },...override});
  return {calls,queries,inspect:options=>service.inspect({...request,...options}),packet:()=>JSON.parse(calls[0].messages[0].content)};
}
test('investigation replays the current formatter and projects only matching receipt evidence',async()=>{
  const f=example();
  assert.deepEqual(await f.inspect(),answer);
  assert.equal(f.queries[0].user,'U');
  assert.equal(f.queries[0].channel,'C');
  assert.equal(f.calls[0].tools,undefined);
  assert.match(f.calls[0].system,/Allowed capabilities/);
  assert.doesNotMatch(f.calls[0].system,/unrelated prompt/);
  assert.doesNotMatch(JSON.stringify(f.packet()),/internal|build-a|build-b/);
  assert.deepEqual(f.packet().replies,[{text:request.visible[1].text,comparison:'I ran this through my current Slack formatter and got: Late.',receipt:{
    delivery:'delivered',replySeconds:2,sameRelease:false,taskReceipt:true,
    checks:['blockedClaim','unverifiedTasks'],evaluationConcerns:['natural']}}]);
  assert.equal(f.packet().previousRequest.text,request.visible[0].text);
  assert.equal(report([{...row,metadata:{feedback:'presentation'}}],[],[]).slack.counts.feedback,1);
});
test('other users, rooms, threads, future and stale records, private fields and edits stay out',async()=>{
  const rows=[{user_id:'other'},{channel_id:'other'},{thread_ts:'96'},{inbound_ts:'101'},{inbound_ts:'-99990'}]
    .map(p=>({...row,...p}));
  const f=example({rows});
  await f.inspect({visible:[...request.visible,...[{user:'other'},{channel:'other'},{thread_ts:'96'},
    {edited:{ts:'99'}},{text:'$999'},{text:'https://private.org'}].map(p=>({user:'B',ts:'99',text:'private',...p}))]});
  assert.doesNotMatch(JSON.stringify(f.packet()),/private|999|delivery|previousRequest|receipt/);
  for(const message of ['password abc','my $500','token please'])assert.equal(await f.inspect({message}),null);
  assert.equal(f.calls.length,1);
});
test('missing delivery can be investigated without reading unrelated messages',async()=>{
  const f=example({rows:[{...row,handling_status:'failed',responded_at:null,metadata:{},response_slack_timestamps:[]}]});
  await f.inspect({visible:request.visible.slice(0,1)});
  assert.deepEqual(f.packet().replies,[]);
  assert.equal(f.packet().previousRequest.delivery,'failed');
  const absent=example({historyRows:async()=>{throw Error('internal');}});
  await absent.inspect();
  assert.equal(absent.packet().replies[0].receipt,undefined);
});
test('abstention is silent and unsafe or incomplete output cannot leak into Slack',async()=>{
  assert.equal(await example({result:{category:'skip',line:''}}).inspect(),null);
  for(const line of ['<@U123>','@everyone','https://private.org','$250','password abc','x'.repeat(400)]){
    const reply=await example({result:{...answer,line}}).inspect();
    assert.notEqual(reply?.line,line);
  }
  for(const opts of [{stop:'max_tokens'},{result:{}},{post:async()=>{throw Error('sensitive');}}]){
    assert.equal((await example(opts).inspect()).category,'other');
  }
});
