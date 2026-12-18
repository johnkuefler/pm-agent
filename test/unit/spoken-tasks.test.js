'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {spokenTasks,spokenCommand,taskAudioObserver}=require('../../src/surfaces/meeting/spoken-tasks');
const {taskDestination}=require('../../src/surfaces/meeting/spoken-task-draft');
const {applyParticipantEvent}=require('../../src/surfaces/meeting/participant-audio');
const {parseRecallTranscriptEvent}=require('../../src/surfaces/meeting/recall-events');
const {observeAudience}=require('../../src/surfaces/meeting/live-discussion');

const { agencyAccess } = require('../../src/runtime/brain/agency-access');
const { zoomMeetings } = require('../../src/integrations/zoom-meetings');

function firstCallDirectory() {
  const memberId='AmnPL5F83CVob3CaaBbBEA', otherId='BmnPL5F83CVob3CaaBbBEA';
  const env={NORA_ZOOM_CLIENT_ID:'client',NORA_ZOOM_CLIENT_SECRET:'secret',NORA_ZOOM_ACCOUNT_ID:'org'};
  const email='member@limelightmarketing.com';
  const member={id:'U',team_id:'T',is_email_confirmed:true,profile:{email,display_name:'Same display name'}};
  const person={id:7,inOwnerCompany:true,email,firstName:'Jordan',lastName:'Staff'};
  const users=new Map([[memberId,{id:memberId,account_id:'org',status:'active',email}],
    [otherId,{id:otherId,account_id:'org',status:'active',email:'different@limelightmarketing.com'}]]);
  const zoom=zoomMeetings({env,http:{post:async()=>({data:{access_token:'token',expires_in:3600}}),
    request:async({url,method})=>{assert.equal(method,'GET');return {data:users.get(url.split('/').at(-1))};}}});
  const access=agencyAccess({store:{read:async()=>null},db:{getState:async()=>({workspace:'T',ids:{}})},
    twGet:async()=>({people:[person]}),slack:async(method,args)=>{
      if(method==='users.lookupByEmail') return {user:args.email===email ? member : null};
      assert.equal(method,'users.info');return {user:member};
    }});
  return {actor:id=>access.taskActor(id,zoom.staffEmail),memberId,otherId,users,member,person};
}

test('first call uses signed Zoom directory identity and current Teamwork permissions for the bare spoken command',async()=>{
  for(const scenario of ['verified','guest','other speaker','Zoom deactivated','lost write permission']) {
    const d=firstCallDirectory(),f=fixture(d.actor);
    f.guest=scenario==='guest';
    const account=scenario==='other speaker'?d.otherId:d.memberId;
    f.join(1,account);f.session.voiceRoster.get('1').speaking=true;
    await f.say('The task is draft the kickoff checklist. Project is Studio sandbox. List is Planning. Assign it to me. Start today, due tomorrow, estimate 30 minutes.',1,account);
    const phrase='Make that a Teamwork task.';
    taskAudioObserver(f.session,()=>{},f.now)({type:'session.input_transcript.delta',delta:phrase});
    await f.say(phrase,1,account);
    if(scenario==='Zoom deactivated') d.users.get(account).status='inactive';
    if(scenario==='lost write permission') f.canAdd=false;
    f.done=true;await f.service.tick();
    assert.equal(f.posts,scenario==='verified'?1:0,scenario);
    if(scenario==='verified') assert.match(f.receipts[0].text,/verified/);
  }
  assert.equal(spokenCommand('She told me to make that a Teamwork task.'),null);
});

test('first-call verification requires an exact active Zoom record and matching current Slack and Teamwork identities',async()=>{
  for(const patch of [{id:'different'},{status:'pending'},{account_id:'different'},{email:'guest@elsewhere.example'}]){
    const d=firstCallDirectory();Object.assign(d.users.get(d.memberId),patch);assert.equal(await d.actor(d.memberId),null);
  }
  const d=firstCallDirectory();
  assert.equal(await d.actor('me'),null);
  assert.equal(await d.actor(d.otherId),null);
  d.member.profile.email='different@limelightmarketing.com';assert.equal(await d.actor(d.memberId),null);
  d.member.profile.email=d.person.email;d.member.is_restricted=true;assert.equal(await d.actor(d.memberId),null);
  d.member.is_restricted=false;d.person.deleted=true;assert.equal(await d.actor(d.memberId),null);
});

const request='Nora, make that a Teamwork task.';
const approve='Nora, confirm task one two three four five six.';
const fields={name:'Draft the kickoff checklist',project:'Studio sandbox',list:'Planning',assignee:'me',
  start_date:'2026-12-10',due_date:'2026-12-11',estimate_minutes:30};
function fixture(firstCallActor) {
  let time=Date.parse('2026-12-09T15:00:00Z'), created;
  const state=new Map(),messages=[],receipts=[],session={transcript:[]};
  const now=()=>time;
  const f={messages,receipts,state,session,now,posts:0,done:false,linked:true,canAdd:true,canAssign:true,projectGrant:true,
    privateList:false,financial:false,chatWorks:true,fields:{...fields},badRead:false,timeout:false};
  const store={read:async k=>structuredClone(state.get(k)),scan:async()=>[...state].map(([key,value])=>({key,value:structuredClone(value)})),
    update:async(k,fn)=>{const prev=state.get(k),next=fn(structuredClone(prev));if(!next)return {changed:false,value:prev};
      next.version=(prev?.version||0)+1;state.set(k,next);return {changed:true,value:next};}};
  const project={id:10,status:'active',name:'Studio sandbox'},list=()=>({id:20,projectId:10,name:'Planning',private:f.privateList});
  const get=async path=>{
    if(path.includes('people/7.json'))return {people:[{id:7,permissions:{'add-tasks':f.canAdd?'1':'0','can-be-assigned-to-tasks-and-milestones':f.canAssign?'1':'0'}}]};
    if(path.includes('/projects.json?'))return {projects:[project],meta:{page:{hasMore:false}}};
    if(path.includes('/tasklists.json'))return {tasklists:[list()]};
    if(path.includes('/tasklists/20.json'))return {tasklist:list()};
    if(path.includes('/projects/10.json'))return {project};
    if(path.includes('/tasks/99.json'))return {task:{id:99,name:f.badRead?'unexpected':created.name,tasklistId:20,
      startDate:created.startAt,dueDate:created.dueAt,estimateMinutes:created.estimatedMinutes,assignees:[{id:7}]}};
    throw Error('unexpected fixture path '+path);
  };
  const actor={team:'T',user:'U',person:'7',name:'Jordan Staff'};
  const dest=taskDestination({get,allow:()=>f.projectGrant,financial:()=>f.financial,extract:async evidence=>{
    assert.ok(evidence.length);f.evidence=evidence;return f.fields;}});
  const service=()=>spokenTasks({store,actorFor:firstCallActor || (async a=>a==='zoom-owner'&&f.linked?actor:null),destination:dest,
    privateChat:async(bot,pid,text)=>{if(!f.chatWorks)throw Error('chat disabled');messages.push({pid,text});},
    receiptDm:async(user,text)=>{
      f.sends=(f.sends||0)+1;
      if(f.dmDown)throw Object.assign(Error('Rate limited'),{retrySafe:true});
      if(f.ambiguous)throw Error('Timeout after send');
      receipts.push({user,text});
      return {ok:true,ts:'100.9',channel:'D123'};
    },ended:async()=>f.done,get,
    send:async(method,path,body)=>{assert.equal(method,'post');assert.equal(path,'/projects/api/v3/tasklists/20/tasks.json');f.posts++;created=body.task;if(f.timeout)throw Error('timeout');return {task:{id:99}};},
    financial:()=>f.financial,now,newCode:()=>'123456'});
  f.service=service();f.restart=()=>{f.service=service();};f.advance=ms=>{time+=ms;};
  const person=(id,account)=>({id,name:'Same display name',extra_data:{zoom:{guest:Boolean(f.guest),conf_user_id:account}}});
  f.join=(id=1,account='zoom-owner',signed=true)=>{
    const body={event:'participant_events.join',data:{bot:{id:'bot'},recording:{id:'rec'},
      data:{participant:person(id,account),timestamp:{absolute:new Date(time).toISOString(),relative:0}}}};
    applyParticipantEvent(session,body,null,signed);observeAudience(session,body);
  };
  f.say=async(text,id=1,account='zoom-owner')=>{
    time+=1000;const body={event:'transcript.data',data:{bot:{id:'bot'},transcript:{id:'tr'},recording:{id:'rec'},
      data:{participant:person(id,account),words:[{text,start_timestamp:{absolute:new Date(time).toISOString(),relative:time/1000},end_timestamp:{relative:time/1000+1}}]}}};
    const {utterance}=parseRecallTranscriptEvent(body);session.transcript.push(utterance);await f.service.hear(body,utterance,session);
    return ()=>f.service.hear(body,utterance,session);
  };
  f.chat=async(text,account='zoom-owner',id=1)=>{time+=1000;
    await f.service.chat({data:{bot:{id:'bot'},recording:{id:'rec'},data:{data:{text},participant:person(id,account),timestamp:{absolute:new Date(time).toISOString()}}}});};
  f.queue=async()=>{f.join();await f.say(request);await f.say(approve);await f.service.microphone('bot','123456');};
  return f;
}

test('a natural visual request is bound to the signed presenter and needs an exact preview approval',async()=>{
  const f=fixture();f.join();
  const turn='Could you turn the third item into a task for me?';
  const share=f.session.sharedWindow={person:'1',view:'Three: Draft the kickoff checklist'};
  f.session.screenSink={ready:()=>true};
  await f.say(turn);
  assert.equal(f.messages.length,0);
  share.draft={turn,label:'Draft the kickoff checklist',at:f.now()};
  await share.tryDraft();
  assert.equal(f.messages.length,1);
  assert.match(f.evidence.at(-1),/visibleLabel/);
  assert.equal(f.posts,0);
  assert.equal([...f.state.values()][0].state,'preview');
  await f.chat(approve);
  assert.equal([...f.state.values()][0].state,'queued');
});
test('a changed window cannot supply a draft to another speaker or after stop',async()=>{
  const f=fixture();f.join();
  const turn='Please make this one a task';
  const share=f.session.sharedWindow={person:'5',view:'Old label',draft:{turn,label:'Old label',at:f.now()}};
  f.session.screenSink={ready:()=>true};
  await f.say(turn);
  share.person='1';share.view='New label';
  await f.say(turn);
  assert.equal(f.messages.length,0);
  assert.equal(f.state.size,0);
});
test('a live attributed request, exact private preview and spoken approval create one verified post-call task across restarts',async()=>{
  const f=fixture();f.join();await f.say('Draft the kickoff checklist in Studio sandbox, Planning. Assign it to me, December 10 to 11, thirty minutes.');
  const replay=await f.say(request);await replay();
  assert.equal(f.messages.length,1);assert.equal(f.messages[0].pid,1);assert.match(f.messages[0].text,/Studio sandbox \/ Planning/);
  f.done=true;await f.service.tick();assert.equal(f.posts,0);f.done=false;
  await f.say(approve);assert.equal([...f.state.values()][0].state,'preview');
  await f.service.microphone('different bot','123456');await f.service.microphone('bot','123456');
  assert.match(f.messages.at(-1).text,/Queued/);await f.service.tick();assert.equal(f.posts,0);
  f.restart();f.done=true;await Promise.all([f.service.tick(),f.service.tick()]);await f.service.tick();
  assert.equal(f.posts,1);assert.equal(f.receipts.length,1);assert.match(f.receipts[0].text,/verified.*\/app\/tasks\/99/);
});

test('a different participant, quoted instruction, unsigned join and expired challenge never authorize a task',async()=>{
  const f=fixture();f.join(1,'zoom-owner',false);await f.say(request);assert.equal(f.state.size,0);
  f.join();f.join(2,'another-account');await f.say('She said "Nora, make that a Teamwork task"');assert.equal(f.state.size,0);
  await f.say(request);await f.service.microphone('bot','123456');await f.say(approve,2,'another-account');
  await f.chat(approve,'another-account',2);await f.say('yes');await f.say('Nora confirm task 555555');
  f.advance(310000);await f.say(approve);f.done=true;await f.service.tick();assert.equal(f.posts,0);
  assert.equal(spokenCommand('Nora make that a Teamwork task unless I say otherwise'),null);
});

test('a complete first-person task plus one spoken request is sufficient, including split audio deltas',async()=>{
  const details='The task is draft the kickoff checklist. Project is Studio sandbox. List is Planning. Assign it to me. Start today, due tomorrow, estimate 30 minutes.';
  for (const mode of ['solo','overlap','no microphone','other speaker','changed account']) {
    const f=fixture();f.join();f.join(2,'second');f.session.voiceRoster.get('1').speaking=true;
    if(mode==='overlap') f.session.voiceRoster.get('2').speaking=true;
    await f.say(details);
    const audio=taskAudioObserver(f.session,()=>{},f.now);
    if(mode!=='no microphone') for(const delta of ['Nora,',' make that',' a Teamwork task.'])
      audio({type:'session.input_transcript.delta',delta});
    if(mode==='other speaker') await f.say('My unrelated idea',2,'second');
    if(mode==='changed account') f.join(1,'second');
    await f.say(request);
    f.done=true;await f.service.tick();assert.equal(f.posts,mode==='solo'?1:0,mode);
    if(mode==='solo') assert.match(f.messages[0].text,/Queued for after this call/);
  }
});

test('provider notification failure after verified creation retries the receipt only',async()=>{
  const f=fixture();await f.queue();f.dmDown=true;f.done=true;await f.service.tick();
  assert.equal(f.posts,1);assert.equal(f.receipts.length,0);f.restart();f.dmDown=false;f.advance(65000);
  await f.service.tick();assert.equal(f.posts,1);assert.equal(f.receipts.length,1);
});

test('a delayed receipt withholds the link after project access is revoked',async()=>{
  const f=fixture();await f.queue();f.dmDown=true;f.done=true;await f.service.tick();
  f.dmDown=false;f.projectGrant=false;f.advance(65000);await f.service.tick();
  assert.equal(f.posts,1);assert.equal(f.receipts.length,1);assert.doesNotMatch(f.receipts[0].text,/\/app\/tasks\//);
});

test('split approval digits survive ASR boundaries and stay tied to the same signed-in speaker',async()=>{
  for(const other of [false,true]){
    const f=fixture();f.join();f.join(2,'second');await f.say(request);
    const audio=taskAudioObserver(f.session,code=>f.service.microphone('bot',code),f.now);
    await audio({type:'session.input_transcript.delta',delta:'Nora, confirm task',start_ms:0,end_ms:1000});
    await audio({type:'session.input_transcript.delta',delta:'One, two, three, four, five, six.',start_ms:2300,end_ms:4200});
    await f.say('Nora, confirm task.');await f.say('One, two, three, four, five, six.',other?2:1,other?'second':'zoom-owner');
    f.done=true;await f.service.tick();assert.equal(f.posts,other?0:1);
  }
});

test('multiple deliberately approved requests survive one call; an old approval cannot queue the next draft',async()=>{
  const f=fixture();await f.queue();await f.say(request);await f.service.tick();
  assert.deepEqual([...f.state.values()].map(r=>r.state),['queued','preview']);
  await f.say(approve);await f.service.microphone('bot','123456');f.done=true;await f.service.tick();await f.service.tick();
  assert.equal(f.posts,2);
});

test('ambiguity stays in Zoom; corrections replace old drafts and in-call chat can approve when muted',async()=>{
  const f=fixture();f.join();f.fields.estimate_minutes=null;await f.say(request);assert.match(f.messages.at(-1).text,/estimated minutes/);
  await f.say(approve);f.fields.estimate_minutes=45;await f.say('Nora, task details, estimate forty five minutes.');
  assert.match(f.messages.at(-1).text,/45 minutes/);await f.chat(approve);f.done=true;await f.service.tick();assert.equal(f.posts,1);
});

test('revoked identity, scoped project grant, task creation or assignment permission, private list and financial gate block queued writes',async()=>{
  for (const [key,value] of Object.entries({linked:false,projectGrant:false,canAdd:false,canAssign:false,privateList:true,financial:true})) {
    const f=fixture();await f.queue();f[key]=value;f.done=true;await f.service.tick();assert.equal(f.posts,0,key);
    assert.equal([...f.state.values()][0].state,'denied',key);
  }
});

test('cancellation, refused private chat, bad readback and ambiguous POST never produce duplicate writes',async()=>{
  const c=fixture();await c.queue();await c.say('Nora cancel that task');c.done=true;await c.service.tick();assert.equal(c.posts,0);
  const f=fixture();f.join();f.chatWorks=false;await assert.rejects(f.say(request));await f.say(approve);f.done=true;await f.service.tick();assert.equal(f.posts,0);
  for(const key of ['badRead','timeout']){
    const h=fixture();await h.queue();h[key]=true;h.done=true;await h.service.tick();h.restart();h.advance(180000);await h.service.tick();
    assert.equal(h.posts,1);assert.doesNotMatch(h.receipts.at(-1).text,/Created and verified/);
  }
});

test('post-call receipts stop on ambiguity and after three explicit refusals, including across restarts',async()=>{
  for(const kind of ['ambiguous','dmDown']){
    const f=fixture();await f.queue();f[kind]=true;f.done=true;
    for(let i=0;i<6;i++){f.restart();await f.service.tick();f.advance(240000);}
    assert.equal(f.posts,1);
    assert.equal(f.sends,kind==='ambiguous'?1:3);
    assert.ok([...f.state.values()].some(r=>r.delivery===(kind==='ambiguous'?'unconfirmed':'failed')));
  }
});
