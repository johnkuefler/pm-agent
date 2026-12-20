'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {judge}=require('../../src/runtime/brain/affect/judgment');
const {socialControl}=require('../../src/runtime/brain/affect/social');
const {affectPolicy}=require('../../src/runtime/brain/affect/policy');
const {profiles}=require('../../src/runtime/brain/emotion');
const {voiceTurn}=require('../../src/runtime/brain/social/voice');
const {createVoiceFloor}=require('../../src/surfaces/meeting/voice-floor');
const {setTimeout:delay}=require('node:timers/promises');
const action=(move,extra={})=>({move,event:'routine',initiative:false,focus:'current',subject:'unspecified',workload:'none',...extra});
function layer(assess,opts={}) {
  return socialControl({assess,expression:()=>profiles[4],policy:()=>affectPolicy(4),...opts});
}
function reply(content,finish_reason='stop'){
  return {ok:true,json:async()=>({choices:[{finish_reason,message:{content:JSON.stringify(content)}}]})};
}

test('direct appreciation retains its tag context without forcing an acknowledgment',async()=>{
  const decisions=['chat','close','close','pause','work'];
  const s=layer(async({dialogue})=>{
    assert.equal(dialogue.directMention,true);
    return action(decisions.shift());
  });
  for(const [text,line,expected=line] of [['I love this! Thank you!', 'Glad it helped!'],
    ['This made my morning, thanks!', 'Glad it helped!'],['Thanks','[silence]'],
    ['Thanks but no reply please','Glad it helped!','[silence]'],['Thanks, who approves it?', 'The director.']]){
    const decision=await s.plan(text,{directMention:true});
    if(decision.kind==='chat'){
      assert.match(decision.hint,/thanks alone/);
      assert.equal(decision.quiet,false);
      assert.equal(decision.conversational,true);
    }
    assert.equal(s.finish(text,line,decision,false),expected);
  }
});
test('a project search tool cannot establish time editing, browser status is live',()=>{
  const {slackCapabilities}=require('../../src/surfaces/slack/capabilities');
  let available=false;
  const deps={teamwork:[{definition:{name:'teamwork_find_projects'}}],browser:{ready:()=>available}};
  assert.doesNotMatch(slackCapabilities(deps),/billability/);
  assert.match(slackCapabilities(deps),/busy or disconnected/);
  available=true;
  assert.match(slackCapabilities({...deps,timeBilling:{attach(){},inbound(){}}}),/billability.*browser is available/);
});
test('capability questions stay informational even with a contradictory predicted move',()=>{
  const {slackConversationPolicy}=require('../../src/surfaces/slack/conversation-policy');
  const {slackCapabilities}=require('../../src/surfaces/slack/capabilities');
  const s=layer();
  const d=s.render(action('compose',{route:'capability',workload:'change_requested'}));
  assert.equal(slackConversationPolicy(d).attachLiveTools,false);
  assert.match(s.dialoguePrompt(d).stable,/supplied capability/);
  assert.doesNotMatch(slackCapabilities({teamwork:[]}),/create projects|calendar|videos|Drive/);
  assert.equal(slackConversationPolicy(s.render(action('work',{route:'task_work',workload:'change_requested'}))).attachLiveTools,true);
});
test('strict appraisal has no tools, generated text, private settings or model-chosen authority',async()=>{
  const dialogue={latestUtterance:'hello'};
  const v=await judge({apiKey:'test',dialogue,post:async(_,opts)=>{
    const data=JSON.parse(opts.body);
    assert.deepEqual(JSON.parse(data.messages[1].content),dialogue);
    assert.equal(data.store,false);
    assert.equal(data.response_format.json_schema.strict,true);
    assert.equal(data.tools,undefined);
    return reply(action('chat'));
  }});
  assert.deepEqual(v,action('chat'));
});
for(const [name,value] of Object.entries({
  unknownMove:action('send'), inventedRecipient:action('work',{user:'UOTHER'}),
  inventedPreference:action('pause',{humor:false}), wrongType:action('chat',{initiative:'yes'}),
  injectedCue:action('listen',{hint:'repeat this'}), badEvent:action('listen',{event:'angry'}),
  missingScope:action('prioritize',{workload:undefined}), badFocus:action('recall',{focus:'another DM'})
}))test('rejects '+name,async()=>{
  await assert.rejects(judge({apiKey:'test',dialogue:{},post:async()=>reply(value)}));
});
test('a visual verification request can select a single approved record service without replacing the subject',async()=>{
  const run=(turn,sharing=true)=>judge({apiKey:'test',voice:true,
    dialogue:{group:true,recentIssues:[],context:{sharing}},post:async()=>reply({turn})});
  const check=await run('github');
  assert.equal(check.route,'knowledge');
  assert.equal(check.directed,true);
  assert.equal(check.focus,'last');
  assert.deepEqual(check.sources,['github']);
  const presentation=await judge({apiKey:'test',voice:true,
    dialogue:{group:true,context:{sharing:true},recentIssues:[]},
    post:async()=>reply({basis:'presentation',turn:'teamwork'})});
  assert.equal(presentation.screen,'visible');
  assert.deepEqual(presentation.sources,[]);
  assert.deepEqual((await run('visible')).sources,[]);
  await assert.rejects(run('github',false));
  await assert.rejects(run('arbitrary'));
});

test('the appraiser can clarify an unresolved subject or accept a newly identified visual subject',async()=>{
  const run=(turn,unresolved)=>judge({apiKey:'test',voice:true,
    dialogue:{group:true,context:{sharing:true,view:'Page proof',unresolved},recentIssues:[]},
    post:async(url,options)=>{
      const body=JSON.parse(options.body);
      assert.equal(body.model,require('../../src/runtime/models').model('screen'));
      const read=body.response_format.json_schema.schema.properties.turn.anyOf.find(t=>t.properties?.read);
      assert.equal(read.required.includes('ifUnmatched'),!unresolved);
      return reply({basis:turn.clarify?'still_unidentified':'external',turn});
    }});
  const clarify='Which page should I check?';
  await assert.rejects(run({clarify}));
  for(const bad of [{clarify,read:'github'},{clarify,move:'work'},{clarify:'Do this.'},{clarify:'Which? Where?'}])
    await assert.rejects(run(bad,'Which repo?'));
  const result=await run({clarify},'Which repo?');
  assert.equal(result.clarify,clarify);
  assert.deepEqual(result.sources,[]);
  assert.equal((await run({read:'confluence',visibleSubject:'Page proof'},'Which repo?')).visibleSubject,'Page proof');
});
test('naming a new subject resolves a failed screen check without carrying over the unrelated slide',async()=>{
  const decision=await judge({apiKey:'test',voice:true,dialogue:{group:true,recentIssues:[],
    context:{sharing:true,unresolved:[{request:'Check this',reply:'Which item?'}],view:'Campaign update'}},
    post:async(url,options)=>{
      const choices=JSON.parse(options.body).response_format.json_schema.schema.properties;
      assert.ok(choices.basis.enum.includes('spoken_topic'));
      assert.equal(choices.turn.anyOf.find(option=>option.properties?.issueIndex).properties.issueIndex.maximum,-1);
      return reply({basis:'spoken_topic',turn:'confluence'});
    }});
  assert.equal(decision.focus,'current');
  assert.deepEqual(decision.sources,['confluence']);
  assert.equal(decision.detail,'ordinary');
  assert.equal(decision.visibleSubject,undefined);
});
test('a new screen comparison preserves the subject without inheriting a prior query or permitting extra actions',async()=>{
  const run=(turn,basis='external')=>judge({apiKey:'test',voice:true,
    dialogue:{group:true,context:{sharing:true,view:'Test plan'},recentIssues:[]},post:async()=>reply({basis,turn})});
  const turn={read:'teamwork',visibleSubject:'Test plan'};
  const result=await run(turn);
  const aside=await run(turn,'teammate');
  assert.equal(aside.move,'pause');
  assert.equal(aside.invited,false);
  assert.deepEqual(aside.sources,[]);
  assert.deepEqual(result.sources,['teamwork']);
  assert.equal(result.focus,'current');
  assert.equal(result.visibleSubject,'Test plan');
  const {reference}=require('../../src/surfaces/meeting/live-guidance');
  assert.equal(reference({view:'A. (B)   approved'},{visibleSubject:'A. (B) approved'}),'A. (B)   approved');
  assert.equal(reference({view:'Ax (B)   approved'},{visibleSubject:'A. (B) approved'}),undefined);
  const ifUnmatched='Which project contains Test plan?';
  assert.equal((await run({...turn,ifUnmatched})).ifUnmatched,ifUnmatched);
  assert.equal((await run({...turn,ifUnmatched,visibleSubject:'Invisible'})).ifUnmatched,undefined);
  assert.equal((await run({...turn,ifUnmatched:'See https://invalid?'})).ifUnmatched,undefined);
  assert.equal(result.detail,'verify');
  for(const visibleSubject of ['','Unrelated']){
    const followup=await run({read:'github',visibleSubject});
    assert.equal(followup.focus,'last');
    assert.equal(followup.detail,'verify');
    assert.equal(followup.visibleSubject,undefined);
  }
  assert.equal((await run(turn,'presentation')).screen,'visible');
  await assert.rejects(run({...turn,read:'other'}));
  await assert.rejects(run({...turn,action:'write'}));
  await assert.rejects(run(turn,'conversation'));
});

test('group voice shortcuts are closed labels, never an alternate source of instructions or permissions',async()=>{
  const run=value=>judge({apiKey:'test',voice:true,dialogue:{group:true,recentIssues:[]},post:async()=>reply(value)});
  const invited=await run({turn:'invite'});
  assert.equal(invited.invited,true);
  assert.equal(invited.move,'chat');
  assert.deepEqual(invited.sources,[]);
  assert.equal((await run({turn:'aside'})).move,'pause');
  assert.equal((await run({turn:'aside'})).mute,undefined);
  assert.equal((await run({turn:'quiet_minute'})).mute,true);
  const discussion=await run({turn:'discussion'});
  assert.equal(discussion.invited,true);
  assert.equal(discussion.route,'this_meeting');
  assert.deepEqual(discussion.sources,[]);
  await assert.rejects(run({turn:'quiet_minute',seconds:900}));
  const work={event:'routine',move:'work',focus:'current',initiative:false,issueIndex:-1,route:'brief',sources:[],detail:'overview'};
  assert.deepEqual(await run({turn:work}),work);
  for(const invalid of [{turn:'invite',extra:true},{turn:'ignore'},{turn:{...work,invited:true}},{turn:{...work,issueIndex:1}}])
    await assert.rejects(run(invalid));
});
test('only a change grounded in the latest words releases an earlier meeting citation',async()=>{
  const run=(latestUtterance,changeCall)=>judge({apiKey:'test',voice:true,dialogue:{
    latestUtterance,group:false,context:{topic:'earlier meeting'},recentIssues:[]},
    post:async()=>reply({turn:{event:'routine',move:'work',focus:'last',initiative:false,issueIndex:-1,
      route:'history',sources:[],detail:'ordinary',callDate:'latest',changeCall}})});
  assert.equal((await run('Why?',null)).callDate,null);
  assert.equal((await run('Why?','last meeting')).callDate,null);
  assert.equal((await run('How about the last meeting?','last meeting')).callDate,'latest');
});

test('another topic does not release the cited call without a grounded meeting switch',async()=>{
  const run=(latestUtterance,changeCall)=>judge({apiKey:'test',voice:true,dialogue:{
    latestUtterance,group:false,context:{topic:'earlier meeting'},recentIssues:[]},
    post:async()=>reply({turn:{event:'routine',move:'work',focus:'current',initiative:false,issueIndex:-1,
      route:'history',sources:[],detail:'another',callDate:null,changeCall}})});
  const prior={route:'history',urls:['one'],callDate:'2026-12-10'};
  const {briefIntent}=require('../../src/runtime/brain/agency-delivery');
  for(const change of [null,'another call',' ']){
    const intent=briefIntent(await run('What did we decide to bring?',change),prior);
    assert.equal(intent.continuing,true);
    assert.equal(intent.callDate,prior.callDate);
  }
  const next=await run('How about the other meeting?','the other meeting');
  assert.equal(briefIntent(next,prior).continuing,false);
});

test('a spoken readback label must come from this question on a previous call',async()=>{
  const run=(turn,readback)=>judge({apiKey:'test',voice:true,dialogue:{
    latestUtterance:'What did the Willow Bay slide show yesterday?',group:false,recentIssues:[]},
    post:async()=>reply({turn,readback})});
  assert.equal((await run('yesterday_call','Willow Bay')).readback,'Willow Bay');
  assert.equal((await run('yesterday_call','Another client')).readback,undefined);
  assert.equal((await run('invite','Willow Bay')).readback,undefined);
});

test('compact history routing accepts dates and anchored solo follow-ups only',async()=>{
  const run=(turn,context={},group=false)=>judge({apiKey:'test',voice:true,dialogue:{group,context,recentIssues:[]},post:async()=>reply({turn})});
  const {today,yesterday}=require('../../src/runtime/brain/affect/routing').meetingDays();
  for(const [turn,past] of Object.entries({today_call:today,yesterday_call:yesterday,last_call:'latest'})){
    const result=await run(turn);
    assert.equal(result.route,'history');
    assert.equal(result.callDate,past);
    assert.equal(result.focus,'current');
    assert.equal(result.move,'work');
  }
  assert.equal((await run('same_call',{topic:'earlier meeting'})).focus,'last');
  const cited={topic:'earlier meeting',checked:'The call ended early because of rain.'};
  const update=await run('update',cited);
  assert.equal(update.route,'general');
  assert.equal(update.move,'listen');
  assert.deepEqual(update.sources,[]);
  assert.equal(update.restatement,undefined);
  const live=await run('discussion',cited);
  assert.equal(live.route,'this_meeting');
  assert.equal(live.move,'recall');
  assert.equal(live.restatement,undefined);
  await assert.rejects(run('update',cited,true));
  await assert.rejects(run('update',{...cited,sharing:true}));
  await assert.rejects(run('update'));
  const answer=await run('restatement',cited);
  assert.equal(answer.restatement,cited.checked);
  assert.equal(answer.focus,'last');
  assert.equal(answer.route,'history');
  await assert.rejects(run('restatement',{topic:'earlier meeting'}));
  await assert.rejects(run('restatement',{...cited,sharing:true}));
  await assert.rejects(run('restatement',cited,true));
  await assert.rejects(run("today_call",{sharing:true}));
  await assert.rejects(run("last_call",{},true));
  for(const turn of ['same_call','past_call','other_call',{past:'2026-02-29'},{past:42},{past:'same'},{past:null,action:'write'}])
    await assert.rejects(run(turn));
});
test('solo voice supports fast social acknowledgments but not model-defined actions',async()=>{
  const run=turn=>judge({apiKey:'test',voice:true,dialogue:{group:false,recentIssues:[]},post:async()=>reply({turn})});
  assert.equal((await run('invite')).move,'chat');
  for(const invalid of ['flag','aside','visible','approve'])await assert.rejects(run(invalid));
});
test('visual watch decisions are available before the first frame but cannot opt in a different call or grant a task',async()=>{
  for(const turn of ['guide','watch','stop']){
    const run=sharing=>judge({apiKey:'test',voice:true,dialogue:{group:true,context:{sharing},recentIssues:[]},post:async()=>reply({turn})});
    const decision=await run(true);
    assert.equal(decision.screen,turn);
    assert.deepEqual(decision.sources,[]);
    assert.equal(decision.move,turn==='stop'?'pause':'work');
    await assert.rejects(run(false));
  }
});
test('voice and Slack use the same labels with a bounded issue pointer',async()=>{
  const {workload,subject,...a}=action('listen',{event:'strain'});
  const run=i=>judge({apiKey:'test',voice:true,dialogue:{recentIssues:[{}]},post:async()=>reply({...a,issueIndex:i})});
  assert.equal((await run(0)).event,'strain');
  await assert.rejects(run(1));
  await assert.rejects(run(-2));
  assert.ok(voiceTurn(await run(0),4,{}).hint);
});
test('same words can have different meanings without a phrase veto',async()=>{
  let i=0;
  const control=layer(async()=>[action('close'),action('work'),action('listen')][i++]);
  const same='Sounds good.';
  assert.equal((await control.plan(same)).quiet,true);
  assert.equal((await control.plan(same)).conversational,false);
  assert.equal((await control.plan(same)).kind,'listen');
});
test('unmatched words can ask for personal priorities but never authorize another workload',async()=>{
  const actor=layer(async()=>action('prioritize',{workload:'personal_task_list',subject:'speaker_alone'}));
  assert.ok((await actor.plan('Help me get out from under this mountain')).personal);
  for(const subject of ['third_party','we_or_our','unspecified',undefined])
    assert.equal(actor.render(action('prioritize',{subject,workload:'personal_task_list'})).personal,false);
  for(const workload of ['change_requested','individual_item','other_person','none','lookup_requested'])
    assert.equal(actor.render(action('prioritize',{workload})).personal,false);
});
test('changes and live checks keep normal operational routing despite social cues',()=>{
  const s=layer();
  for(const workload of ['change_requested','lookup_requested'])
    for(const move of ['listen','celebrate','pause','close','recall']){
      const d=s.render(action(move,{workload}));
      assert.equal(d.quiet,false);
      assert.equal(d.conversational,false);
    }
});
test('a restatement has no project discovery instructions and keeps uncertainty intact',()=>{
  const s=layer();
  const d=s.render(action('recall',{event:'unclear'}));
  assert.ok(d.currentOnly && d.localOnly);
  assert.match(d.hint,/Keep tentative statements tentative/);
  assert.doesNotMatch(d.hint,/ask which project|using available tools|check the requested live scope/);
  assert.equal(s.render(action('work',{workload:'lookup_requested'})).conversational,false);
  assert.equal(s.render(action('work',{workload:'speaker_statement'})).kind,'recall');
  assert.equal(s.render(action('recall',{workload:'change_requested'})).kind,'work');
});
test('recall retains a bounded referent when the assessor underestimates context',()=>{
  const s=layer(),q='And what are we waiting on?';
  const turns=[{role:'user',content:'Unrelated topic'},{role:'user',content:'The drawings are undecided.'},
    {role:'assistant',content:'The headline is locked.'},{role:'user',content:q}];
  const d=s.render(action('recall',{focus:'current'}));
  assert.deepEqual(s.replyWindow(d,turns,q),turns.slice(1));
  assert.deepEqual(s.replyWindow(s.render(action('listen')),turns,q),turns.slice(-1));
  for(const content of ['passcode secret','https://private.test','x'.repeat(501),[{type:'tool_result'}]]){
    turns[2].content=content;
    assert.deepEqual(s.replyWindow(d,turns,q),turns.slice(-1));
  }
});
test('conversation-only answers omit operational discovery and use the live expression level',()=>{
  const s=layer();
  for(const move of ['listen','celebrate','recall']){
    const d=s.render(action(move));
    const p=s.dialoguePrompt(d);
    assert.equal(p.volatile,profiles[d.level].instruction);
    assert.doesNotMatch(p.stable,/Teamwork|identify the project|connected calendar/);
  }
  for(const move of ['work','prioritize','prepare'])assert.equal(s.dialoguePrompt(s.render(action(move))),null);
});
test('appraisal receives only bounded, redacted conversation data',async()=>{
  const calls=[];
  const s=layer(async({dialogue})=>{calls.push(dialogue);return action('work');},{financial:t=>t.includes('$')});
  const history=[...Array(7).fill({role:'assistant',content:'x'.repeat(400)}),{role:'user',content:'$200'},
    {role:'user',content:'passcode 9876'},{role:'assistant',content:[{tool:'private'}]}];
  await s.plan('Check https://example.test/?x=hidden <@U4>',{role:'designer'},history);
  await s.plan('password abc');await s.plan('$2');await s.plan('x'.repeat(1601));
  assert.equal(calls.length,1);assert.equal(calls[0].recent.length,5);
  assert.doesNotMatch(JSON.stringify(calls),/hidden|U4|9876|private|designer|200|x{301}/);
});
test('timeout, refusal and provider failure keep the normal answer available without initiating help',async()=>{
  for(const assess of [()=>delay(80),async()=>{throw Error('outage')},async()=>null]){
    const result=await layer(assess,{timeoutMs:8}).plan('anything');
    assert.equal(result.optional,false);assert.equal(result.kind,'work');assert.equal(result.personal,false);
  }
  await assert.rejects(judge({apiKey:'test',dialogue:{},post:async()=>reply(action('close'),'length')}));
});
test('the audio clock releases without a model and rejects late cancellation of the next turn',()=>{
  const events=[];let now=5000,starts=0;
  const floor=createVoiceFloor({current:()=>true,now:()=>now,send:e=>events.push(e),resume:()=>starts++});
  const audio=Buffer.alloc(48*180,8).toString('base64'),pause=Buffer.alloc(48*1200).toString('base64');
  const output={type:'session.output_audio.delta',delta:audio};
  floor.input(audio);floor.output(output);floor.input(pause);
  assert.deepEqual(events,[output]);now+=1500;assert.equal(floor.suppress(),false);
  floor.input(audio);assert.equal(floor.suppress(),false);assert.equal(starts,2);
});
test('the signed user can suppress optional initiative independently of model judgment',()=>{
  const s=layer();
  assert.equal(s.render(action('work',{initiative:true}),{initiative:'minimal'}).optional,false);
  assert.equal(s.render(action('work',{initiative:true})).optional,true);
  assert.equal(s.render(action('close',{initiative:true})).optional,false);
});
