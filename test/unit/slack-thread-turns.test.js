'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {createHmac} = require('node:crypto');
const {threadTurns, chooseTurn} = require('../../src/surfaces/slack/thread-turns');
const {verifySlackRequest} = require('../../src/runtime/source-attestation');
const {profiles} = require('../../src/runtime/brain/emotion');
const {isObviouslyNotForNora} = require('../../src/surfaces/slack/conversation-policy');

const now = 1797027075000, thread = '1797026992.844979', ts = '1797027057.366749';
const base = {type:'message', channel:'G1', channel_type:'group', thread_ts:thread, ts, user:'U2',
  text:'Didn’t think dentists did gift cards'};
const reply = 'My backup plan was a subscription to the tooth cloud.';
function signed(event) {
  const body={team_id:'T',event_id:'Ev1',event};
  const timestamp=String(now/1000), rawBody=JSON.stringify(body);
  const signature='v0='+createHmac('sha256','fixture').update('v0:'+timestamp+':'+rawBody).digest('hex');
  const result=verifySlackRequest({body,rawBody,timestamp,signature,signingSecret:'fixture',now:new Date(now)});
  return [body,result.attestation];
}
function edit() {
  return {type:'message',subtype:'message_changed',channel:'G1',channel_type:'group',ts:'1797027074.001',
    previous_message:{...base,text:'He'},message:{...base,edited:{user:base.user,ts:'1797027074.000'},
      text:'He’s the worst. And word on the digital streets is that he smells bad too'}};
}
function setup(event=base, overrides={}) {
  const m=event.message || event;
  const rows=[{user:'U3',ts:thread,text:'Please talk to <@UBOT> about his attitude.'},
    {user:'NORA',ts:'1797027050.830209',text:'Natural talent for hiring, clearly.'},m];
  const sent=[],claims=new Map(),prompts=[],marks=[],joined=[],edits=[];
  const original={interaction_id:'slack:G1:'+ts,thread_ts:thread,handling_status:'intentionally_skipped',
    metadata:{reason:'addressed_to_someone_else'}};
  const services={
    botId:()=> 'NORA',clock:()=>now,active:(c,t)=>c==='G1'&&t===thread,revision:()=> 'v1',
    joined:(...args)=>joined.push(args),expression:()=>profiles[4],financial:s=>s.includes('$'),
    historyRows:async()=>[original],identity:async id=>({isBot:id==='UBOT',name:'AI Guy',id}),
    auditLog:{recordInbound:async data=>edits.push(data),mark:async(id,data)=>marks.push(data)},
    store:{update:async (key,fn)=>{const v=fn(claims.get(key));if(v)claims.set(key,v);return {changed:!!v};}},
    read:async()=>rows,decide:async packet=>{prompts.push(packet);return 'REPLY\n'+reply;},
    send:async(...args)=>{sent.push(args);return {ok:true,ts:'receipt'};},...overrides,
  };
  const [body,attestation]=signed(event);
  const run=(proof=attestation)=>threadTurns(services)([],event.text||'',body,proof);
  return {sent,marks,prompts,joined,edits,run,rows,original,services};
}
test('a capability answer in an active exchange stays read-only and is delivered once',async()=>{
  const line='I can create Teamwork projects. DM me the project name, client and scope.';
  const capabilities=()=> 'Enabled facts';
  const decide=packet=>chooseTurn(packet,async(_,body)=>{
    assert.equal(body.tools,undefined);
    assert.match(body.system,/Enabled facts/);
    return {data:{stop_reason:'end_turn',content:[{type:'text',text:JSON.stringify({decision:'ABILITY',line})}]}};
  },capabilities);
  const f=setup({...base,text:'Can Nora create a Teamwork project?'},{capabilities,decide});
  assert.equal(await f.run(),false);
  assert.equal(await f.run(),false);
  assert.deepEqual(f.sent,[['G1',line]]);
  assert.equal(f.marks[0].metadata.reason,'capability');
});
test('an untagged teammate can continue a live joke after restart without access to tools',async()=>{
  const f=setup();
  assert.equal(await f.run(),false);
  assert.deepEqual(f.sent,[['G1',reply]]);
  assert.deepEqual(f.joined,[['G1',thread]]);
  assert.equal(f.prompts[0].allowBanter,true);
  assert.equal(f.prompts[0].recent.length,2);
  assert.match(f.prompts[0].recent[0].text,/AI Guy \(software bot\)/);
  assert.deepEqual(f.marks[0].response_slack_timestamps,['receipt']);
  assert.equal(f.marks[0].handling_status,'delivered');
});
test('a recently expanded fragment gets one reply across retries and concurrent edits',async()=>{
  const f=setup(edit());
  await Promise.all([f.run(),f.run()]);
  await f.run();
  assert.equal(f.sent.length,1);
  assert.equal(f.edits.length,1);
  assert.equal(f.edits[0].inboundTs,ts);
  assert.match(f.edits[0].inboundText,/digital streets/);
  assert.equal(f.marks[0].metadata.reason,'edited_callback');
});
test('an edit never invokes work and cannot reopen an answered, stale or different message',async()=>{
  for (const patch of [{handling_status:'delivered'},{responded_at:'earlier'},{thread_ts:'other'},
    {metadata:{reason:'routing_gate'}},{handling_status:'processing'}]) {
    const f=setup(edit());Object.assign(f.original,patch);await f.run();assert.equal(f.sent.length,0);
  }
  for (const patch of [{user:'U3'},{edited:{user:'U3'}},{app_id:'A'},{bot_id:'B'},{files:[{}]},
    {thread_ts:'different'},{text:'Create a Teamwork task'},{text:'<@U4> hey there'},{text:'He'}]) {
    const e=edit();Object.assign(e.message,patch);const f=setup(e);assert.equal(await f.run(),false);assert.equal(f.sent.length,0);
  }
  const work=setup(edit(),{decide:async()=> 'WORK'});
  assert.equal(await work.run(),false);
  const old=setup(edit(),{clock:()=>now+121000});await old.run();assert.equal(old.sent.length,0);
  const unsigned=setup(edit());await unsigned.run(null);assert.equal(unsigned.sent.length,0);
});
test('side chatter, other bots, explicit quiet, sensitive details and silent mode do not get social replies',async()=>{
  for (const patch of [{user:'NORA'},{bot_id:'B'},{app_id:'A'},{channel_type:'im'},{thread_ts:null},
    {text:'<@U4> what do you think?'},{text:'The budget is $90'},{text:'My password is a secret'}]) {
    const f=setup({...base,...patch});await f.run();assert.equal(f.sent.length,0);
  }
  for(const opt of [{revision:()=>null},{active:()=>false},{expression:()=>profiles[0]},{read:async()=>null},
    {identity:async id=>({id,isBot:true})},{identity:async()=>null},
    {decide:async()=> 'SKIP'},{decide:async()=>{throw Error('timeout');}}]){
    const f=setup(base,opt);await f.run();assert.equal(f.sent.length,0);
  }
  const f=setup();f.rows[1].user='someone else';await f.run();assert.equal(f.sent.length,0);
});
test('clear callbacks can span two teammates within an active thread but do not cross side exchanges',async()=>{
  for (const [between,expected] of [
    [['That tracks'],1],[['That tracks','Good luck with that'],1],
    [['First','Second','Third'],0],[['<@U4> thoughts?'],0],[['The budget is $100'],0],
  ]) {
    const f=setup();
    f.rows[0].ts=String(Number(ts)-910);
    f.rows[1].ts=String(Number(ts)-900);
    f.rows.splice(2,0,...between.map((text,i)=>({ts:String(Number(ts)-5+i),user:'U'+(4+i),text})));
    await f.run();
    assert.equal(f.sent.length,expected);
  }
});
test('a human name never supplies bot status and private links stay out of the decision',async()=>{
  const f=setup(base,{identity:async id=>({id,name:'AI Guy',isBot:false})});
  f.rows[0].text+=' https://example.org/private';
  await f.run();
  assert.deepEqual(f.prompts[0].softwareBots,[]);
  assert.doesNotMatch(JSON.stringify(f.prompts[0]),/example.org|software bot/);
});
test('recheck the latest thread, audience and expression after drafting',async()=>{
  for (const invalidate of [f=>f.rows.push({user:'U4',ts:'1797027068',text:'Moving on'}),
    f=>f.services.revision=()=> 'v2', f=>f.services.expression=()=>profiles[0],
    f=>f.rows[2]={...base,text:'actually forget it'}]){
    const f=setup();
    f.services.decide=async()=>{invalidate(f);return 'REPLY '+reply;};
    const deps={...f.services,revision:()=>f.services.revision(),expression:()=>f.services.expression()};
    await threadTurns(deps)([],base.text,...signed(base));
    assert.equal(f.sent.length,0);
  }
});
test('work continues through normal permissions and unsafe model drafts are dropped',async()=>{
  for (const text of ['Why','how','yes','no'])assert.equal(isObviouslyNotForNora(text,'NORA'),false);
  assert.equal(isObviouslyNotForNora('He','NORA'),false);
  const f=setup({...base,text:'Why?'},{decide:async()=> 'WORK'});
  assert.equal(await f.run(),true);assert.equal(f.sent.length,0);
  for (const text of ['[silence]','@channel wake up','<@U4>','https://bad.test','$200','I created the task.',
    'Natural talent for hiring, clearly.','two\nlines']) {
    const f=setup(base,{decide:async()=> 'REPLY '+text});await f.run();assert.equal(f.sent.length,0);
  }
});
test('a valid structured line cannot leak a stray closing brace into delivery, history or audit',async()=>{
  const line='I do reactions, a little restraint, and apparently zero tasks moved.';
  const decide=packet=>chooseTurn(packet,async()=>{
    assert.equal(packet.recent.at(-1).text,'Zero complaints.');
    return {data:{stop_reason:'end_turn',content:[{type:'text',text:JSON.stringify({decision:'REPLY',line:line+'}'})}]}};
  });
  const f=setup({...base,text:'Oh she does reactions?!'},{decide});
  f.rows[1].text='Zero complaints.}';
  await f.run();
  assert.deepEqual(f.sent,[['G1',line]]);
  assert.equal(f.marks[0].response_text,line);
});
test('the thread decision model has no tools and rejects incomplete generations',async()=>{
  const decision=await chooseTurn({allowBanter:true},async(url,req)=>{
    assert.equal(req.tools,undefined);
    assert.match(req.system,/SKIP/);
    return {data:{stop_reason:'max_tokens',content:[{type:'text',text:'REPLY something'}]}};
  });
  assert.equal(decision,'SKIP');
});

test('thread judgment is structured and never accepts a freeform command',async()=>{
  const choose=(decision,line='')=>chooseTurn({allowBanter:true},async(_,req)=>{
    assert.equal(req.output_config.format.schema.additionalProperties,false);
    return {data:{stop_reason:'end_turn',content:[{type:'text',text:JSON.stringify({decision,line})}]}};
  });
  assert.equal(await choose('WORK'),'WORK');
  assert.equal(await choose('CARE','Take your time.'),'CARE Take your time.');
  assert.equal(await choose('REACT heart'),'REACT heart');
  assert.equal(await choose('PAUSE','some text'),'SKIP');
  assert.equal(await choose('REPLY'),'SKIP');
  assert.equal(await choose('POST'),'SKIP');
});
test('a relevant win gets at most one reaction and never an emoji message fallback',async()=>{
  for(const reacted of [true,false]){
    const reactions=[];
    const f=setup({...base,text:'We finally got the approval!'},{
      decide:async()=> 'REACT tada',react:async(...args)=>{reactions.push(args);return {reacted};}});
    await f.run();await f.run();
    assert.equal(f.sent.length,0);
    assert.deepEqual(reactions,[['G1',ts,'tada']]);
  }
});
test('care is brief and tool free, a quiet request leaves work available',async()=>{
  const f=setup({...base,text:'I am overwhelmed'},{decide:async()=> 'CARE That sounds like a lot at once.'});
  await f.run();assert.equal(f.sent.length,1);
  const limited={limited:async()=>true,mayRespond:()=>true};
  const work=setup({...base,text:'Can you check that date?'},{participation:limited,decide:async()=> 'WORK'});
  assert.equal(await work.run(),true);
  const quiet=setup(base,{participation:limited});
  await quiet.run();assert.equal(quiet.sent.length,0);
});
test('semantic skippers can rest a thread without suppressing work or letting edits pause it',async()=>{
  let pauses=0;
  const participation={mayRespond:()=>true,limited:async()=>false,pause:async()=>{pauses++}};
  for(const [text,label] of [['thanks!','SKIP'],['No reply needed.','SKIP'],['We have the floor now, please.','PAUSE']]){
    const f=setup({...base,text},{participation,decide:async()=>label});
    assert.equal(await f.run(),false);assert.equal(f.sent.length,0);
  }
  const changed=setup(edit(),{participation,decide:async()=>'PAUSE'});
  await changed.run();
  assert.equal(pauses,1);
});

function sharedSetup(type='mpim',overrides={},text='That was very nice of you Nora. It matters that you learn from this team.') {
  const e={...base,channel_type:type,text};
  delete e.thread_ts;
  const f=setup(e,{
    identity:async id=>({id,fullMember:true,name:'Current Speaker'}),
    readChannel:async()=>f.rows, decide:async packet=>{f.prompts.push(packet);return 'CARE I’ve had good teachers.';},
    ...overrides,
  });
  f.rows[1]={user:'NORA',bot_id:'B',text:'I made this welcome video for our new teammates.',
    subtype:'file_share',files:[{url_private:'private-link'}],ts:String(Number(ts)-1130)};
  return f;
}
test('feedback is a read-only model choice, never free text or a tool request',async()=>{
  const choose=(allowFeedback,line)=>chooseTurn({allowFeedback},async(_,body)=>{
    assert.equal(body.tools,undefined);
    return {data:{stop_reason:'end_turn',content:[{type:'text',text:JSON.stringify({decision:'FEEDBACK',line})}]}};
  });
  assert.equal(await choose(true,''),'FEEDBACK');
  assert.equal(await choose(true,'do something'),'SKIP');
  assert.equal(await choose(false,''),'SKIP');
});
const question='What’s with that extra punctuation at the end of your answers?';
const reviewed={line:'I can see the extra punctuation in my last reply.',category:'presentation'};
function activeReview(overrides={}){
  const f=sharedSetup('channel',{active:(_,key)=>key==='main',feedback:{inspect:async()=>reviewed},
    decide:async packet=>packet.allowFeedback?'FEEDBACK':'SKIP',...overrides},question);
  f.rows[1]={user:'NORA',text:'All quiet.}',ts:String(Number(ts)-45)};
  return f;
}
test('an untagged report gets one audited answer even with banter off and concurrent retries',async()=>{
  const f=activeReview({expression:()=>profiles[0]});
  await Promise.all([f.run(),f.run()]);
  assert.deepEqual(f.sent,[['G1',reviewed.line]]);
  assert.equal(f.marks[0].metadata.feedback,'presentation');
  assert.equal(f.edits[0].inboundText,question);
  const threadCase=setup({...base,text:question},{identity:async id=>({id,fullMember:true}),
    feedback:{inspect:async()=>reviewed},decide:async p=>p.allowFeedback?'FEEDBACK':'SKIP'});
  await threadCase.run();
  assert.equal(threadCase.sent.length,1);
});
test('feedback respects membership, participation, quiet, signed author, current context and audience',async()=>{
  let checks=0;
  for(const override of [{active:()=>false},{identity:async id=>({id,fullMember:false})},
    {participation:{mayRespond:()=>true,limited:async()=>true}},{decide:async()=> 'SKIP'}]){
    const f=activeReview({feedback:{inspect:async()=>{checks++;return reviewed;}},...override});
    await f.run();
    assert.equal(f.sent.length,0);
  }
  assert.equal(checks,0);
  for(const change of ['context','access','newer','abstain']){
    let grant='current';
    const f=activeReview({revision:()=>grant,feedback:{inspect:async()=>{
      if(change==='context')f.rows[1]={...f.rows[1],text:'edited'};
      if(change==='access')grant='new';
      if(change==='newer')f.rows.push({...base,ts:String(Number(ts)+1)});
      return change==='abstain'?null:reviewed;
    }}});
    await f.run();
    assert.equal(f.sent.length,0,change);
  }
  const unsigned=activeReview();await unsigned.run(null);assert.equal(unsigned.sent.length,0);
});
test('signed DMs and mentions inspect the delivered text, stop on edits and never invoke work',async()=>{
  for(const type of ['message','app_mention']){
    const event={...base,type,text:question,thread_ts:undefined,channel_type:type==='message'?'im':'channel'};
    const [,source]=signed(event);
    let changed=false,calls=0;
    const service=require('../../src/surfaces/slack/self-review').feedbackService({
      historyRows:async()=>[],financial:()=>false,capabilities:()=>'',
      history:async()=>[{...event,...(changed&&calls%2===1&&{edited:{ts:'later'}})}],
      post:async()=>{calls++;return {data:{stop_reason:'end_turn',content:[{type:'text',text:JSON.stringify(reviewed)}]}};}
    });
    const sent=[],marks=[];
    const args={source,channel:event.channel,user:event.user,ts,bot:'NORA',identity:{id:event.user,fullMember:true},
      send:async(o,text)=>{sent.push(text);return {ok:true,ts:'ok'};},mark:async(_,p)=>marks.push(p)};
    await service.direct({...args,user:'wrong'});
    assert.equal(calls,0);
    changed=true;
    await service.direct(args);
    assert.equal(marks.at(-1).handling_status,'superseded');
    changed=false;
    assert.equal(await service.direct(args),reviewed.line);
    assert.deepEqual(sent,[reviewed.line]);
    assert.equal(marks.at(-1).metadata.feedback,'presentation');
  }
});
test('group DM after an uploaded video gets one main reply without a tag or a remembered session',async()=>{
  const f=sharedSetup();
  await Promise.all([f.run(),f.run()]);
  assert.deepEqual(f.sent,[['G1','I’ve had good teachers.']]);
  assert.deepEqual(f.prompts[0].recent,[{speaker:'Nora',text:f.rows[1].text}]);
  assert.equal(f.prompts[0].speakerName,'Current Speaker');
  assert.deepEqual(f.joined,[['G1','main']]);
  assert.equal(f.marks[0].response_kind,'channel_reply');
});
test('top-level callbacks keep human braces and compare cleaned replies before posting',async()=>{
  const f=sharedSetup('group',{active:()=>true,decide:async packet=>{
    f.prompts.push(packet);
    return 'REPLY Same joke.';
  }});
  f.rows[1].text='Same joke.}';
  f.rows.splice(2,0,{user:'U7',ts:String(Number(ts)-10),text:'I typed this.}'});
  await f.run();
  assert.deepEqual(f.prompts[0].recent.map(row=>row.text),['Same joke.','I typed this.}']);
  assert.deepEqual(f.sent,[]);
});
test('top-level social replies require recent channel participation and never route to work',async()=>{
  for (const type of ['group','channel']) {
    const cold=sharedSetup(type);await cold.run();assert.equal(cold.prompts.length,0);
    const warm=sharedSetup(type,{active:(channel,key)=>key==='main'});await warm.run();assert.equal(warm.sent.length,1);
  }
  for(const decision of ['WORK','SKIP']) {
    const f=sharedSetup('mpim',{decide:async()=>decision});
    assert.equal(await f.run(),false);assert.equal(f.sent.length,0);
  }
});
test('shared follow-ups require current signed human context and a fresh audience check',async()=>{
  for (const change of [
    f=>f.rows[1].ts=String(Number(ts)-1900),
    f=>f.rows[1].user='someoneElse',
    f=>f.rows[1].text='The fee is $100',
    f=>f.rows.push({...base,user:'U5',ts:String(Number(ts)+4)}),
    f=>f.services.identity=async id=>({id,fullMember:false}),
    f=>f.services.decide=async()=>{f.rows[1]={...f.rows[1],text:'replacement'};return 'CARE Thanks.';},
    f=>{let allowed=true;f.services.revision=()=>allowed && 'v1';f.services.decide=async()=>{allowed=false;return 'CARE Thanks.';};},
    f=>f.services.expression=()=>profiles[0],
    f=>f.services.readChannel=async()=>null,
  ]){
    const f=sharedSetup();change(f);await f.run();assert.deepEqual(f.sent,[]);
  }
  const f=sharedSetup();await f.run(null);assert.deepEqual(f.sent,[]);
});

test('the social limit counts all recent turns even when only the latest exchange goes to the model',async()=>{
  const f=sharedSetup('mpim',{participation:require('../../src/runtime/brain/social/participation').participation({
    store:{read:async()=>null},avoidHumor:async()=>false,
  })});
  f.rows.splice(2,0,...[31,21,10].map(age=>({user:'NORA',text:'Earlier.',ts:String(Number(ts)-age)})));
  await f.run();
  assert.equal(f.prompts.length,0);
  assert.equal(f.sent.length,0);
});

function groupRequest(text,overrides={}) {
  const event={...base,channel:'C123',channel_type:'mpim',text};
  delete event.thread_ts;
  const calls=[];
  const f=setup(event,{
    identity:async id=>({id,fullMember:true,name:'Current Speaker'}),
    readChannel:async()=>f.rows,
    groupAssistant:{
      scope:()=>({revision:'r1',resources:[],catalog:{},actions:[]}),
      answer:async opts=>{calls.push(opts);return {text:'Try a hometown tour.'};},
    },
    decide:async packet=>{f.prompts.push(packet);return 'WORK';},
    ...overrides,
  });
  f.rows.splice(0,2,
    {user:'NORA',bot_id:'B',subtype:'file_share',files:[{url_private:'private-link'}],
      text:'Here is the welcome video.',ts:String(Number(ts)-43200)},
    {user:'U3',text:'Thank you for doing that.',ts:String(Number(ts)-42100)});
  return {...f,event,calls};
}

test('an overnight group request after a video gets one main answer with the current speaker and no DM context',async()=>{
  const f=groupRequest('Nora I liked that. Can you suggest a few ideas for a virtual team hangout?');
  await Promise.all([f.run(),f.run()]);
  assert.deepEqual(f.sent,[['C123','Try a hometown tour.']]);
  assert.equal(f.prompts[0].groupDM,true);
  assert.deepEqual(f.calls[0].groupSpeaker,{name:'Current Speaker'});
  assert.deepEqual(f.calls[0].history,[{answer:'Here is the welcome video.'},
    {question:'Thank you for doing that.',sameRequester:false}]);
  assert.equal(f.edits[0].inboundText,'');
  assert.ok(f.marks.some(r=>r.metadata.reason==='group_answer' && !r.response_text));
});

test('a name or Slack tag can start a cold group DM, even at zero emotion with social replies paused',async()=>{
  for(const name of ['Nora','<@NORA>']){
    const f=groupRequest(name+' can you draft a short invitation?',{
      expression:()=>profiles[0],participation:{limited:async()=>true,mayRespond:()=>false},
    });
    f.rows.splice(0,2);
    assert.equal(await f.run(),false);
    assert.equal(f.sent.length,1);
    assert.equal(f.prompts[0].allowBanter,false);
    assert.deepEqual(f.calls[0].history,[]);
    assert.ok(!f.calls[0].question.includes('<@'));
  }
});

test('a short overnight follow-up can continue the group exchange, but side conversations stay quiet',async()=>{
  const f=groupRequest('Why?');
  await f.run();
  assert.equal(f.sent.length,1);
  const cold=groupRequest('Why?');
  cold.rows[0].ts=String(Number(ts)-31*86400);
  await cold.run();
  assert.equal(cold.prompts.length,0);
  const side=groupRequest('Lee, what did you think of Nora’s video?',{decide:async()=> 'SKIP'});
  await side.run();
  assert.equal(side.calls.length,0);
  assert.equal(side.sent.length,0);
});

test('group answers never expose private grants, honor revocation and cannot inherit actions',()=>{
  const {groupReadScope}=require('../../src/runtime/access-context');
  const cfg={workspace:'T',actors:{U:{resources:['private','shared'],actions:['meet']}},
    resources:{private:{title:'private'},shared:{title:'shared'}},channels:{}};
  const o={team:'T',channel:'C',user:'U',direct:true};
  assert.deepEqual(groupReadScope(cfg,o,true).catalog,{});
  cfg.channels.C={resources:['shared'],actions:['meet']};
  const scope=groupReadScope(cfg,o,true);
  assert.deepEqual(scope.resources,['shared']);
  assert.deepEqual(scope.catalog,{shared:cfg.resources.shared});
  assert.deepEqual(scope.actions,[]);
  assert.deepEqual(groupReadScope(cfg,o,false).resources,[]);
  assert.deepEqual(groupReadScope(cfg,{...o,user:'other'},true).resources,[]);
  assert.equal(groupReadScope(cfg,{...o,team:'other'},true),null);
  cfg.actors.U.revoked=true;
  assert.equal(groupReadScope(cfg,o,true),null);
  cfg.actors.U.revoked=false;
  cfg.channels.C.revoked=true;
  assert.equal(groupReadScope(cfg,o,true),null);
});

test('group work rejects unsigned, altered, stale, restricted, automated, external and file requests',async()=>{
  for(const change of [
    f=>f.event.text='Nora please do something else',
    f=>f.services.clock=()=>now+130000,
    f=>f.services.identity=async id=>({id,fullMember:false}),
    f=>f.services.identity=async()=>({id:'wrong',fullMember:true}),
    f=>f.event.bot_id='B', f=>f.event.user_team='other', f=>f.event.files=[{}],
    f=>f.services.readChannel=async()=>null, f=>f.services.groupAssistant.scope=()=>null,
  ]){
    const f=groupRequest('Nora can you help?');change(f);await f.run();
    assert.equal(f.calls.length,0);assert.equal(f.sent.length,0);
  }
  const f=groupRequest('Nora can you help?');await f.run(null);
  assert.equal(f.calls.length,0);
});

test('no group delivery after access or context changes, unverified writes, mentions or financial output',async()=>{
  for(const change of [
    f=>{f.services.groupAssistant.scope=()=>({revision:'r2'});return 'A suggestion.';},
    f=>{f.rows[0].text='Edited.';return 'A suggestion.';},
    f=>{f.rows.push({...base,ts:String(Number(ts)+1)});return 'A suggestion.';},
    ()=> 'I created the Teamwork task.',()=> 'The fee is $400.',()=> '<!channel> Hello!',
  ]){
    const f=groupRequest('Nora can you create a Teamwork task?');
    f.services.groupAssistant.answer=async()=>({text:change(f)});
    await f.run();assert.equal(f.sent.length,0);
  }
});
