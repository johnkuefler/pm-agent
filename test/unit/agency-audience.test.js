'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {agencyDelivery,readableSection}=require('../../src/runtime/brain/agency-delivery');
const {fingerprint}=require('../../src/runtime/brain/agency-summary');
const {zoomAccount,agencyHistory}=require('../../src/runtime/brain/agency-history');
const {agencyAccess}=require('../../src/runtime/brain/agency-access');
const {agencyDocuments}=require('../../src/runtime/brain/agency-documents');
const {accountKey}=require('../../src/runtime/brain/agency-access');
const {briefIntent}=require('../../src/runtime/brain/agency-delivery');
test('absent or invalidated appraisals keep delegated questions on the scoped reader',()=>{
  assert.equal(briefIntent(null).asking,false);
  assert.equal(briefIntent(null,{client:'Previous client',route:'brief'}).continuing,false);
});
const client={id:'a',name:'Client A'};
const source={type:'teamwork',key:'12',title:'Work',url:'https://example.org/work',text:'Page ready.',at:10};
test('a permitted Confluence page stays readable between hourly refreshes and expires at two hours',async()=>{
  const stamp=1000;
  let time=stamp+59*60000,reads=0;
  const documents=agencyDocuments({now:()=>time,store:{read:async()=>({updated:stamp,clients:{a:['12']}})},
    knowledge:async()=>{reads++;return {title:'Client A kickoff',content:'Approved steps.',url:'https://example.org/page'};}});
  const scope={resources:['grant'],catalog:{grant:{type:'confluence',cloudId:'cloud'}},revision:'1'};
  const topic={...client,aliases:[client.name]};
  assert.equal((await documents.read(topic,scope)).length,1);
  time=stamp+120*60000;
  assert.deepEqual(await documents.read(topic,scope),[]);
  assert.equal(reads,1);
});
function delivery(overrides={}) {
  const value={sections:[source],summary:{text:'Page ready.',refs:[0]},hash:fingerprint([source]),meetings:[{id:'record'}]};
  return agencyDelivery({briefs:{read:async()=>value},history:{linked:async()=>false},financial:()=>false,...overrides});
}
test('a verified staff DM can receive the brief and its source',async()=>{
  const r=await delivery().respond('current brief',client,async()=>({staff:true,users:['staff']}),null,null,{detail:'overview'});
  assert.equal(r.text,'Page ready.');
  assert.equal(r.sources[0].url,source.url);
});
test('a newly unauthorized audience cannot receive the cached synthesis or its source names',async()=>{
  let count=0;
  const r=await delivery().respond('current brief',client,async()=>({staff:++count===1,users:[]}),null,null,{detail:'overview'});
  assert.match(r.text,/this audience/);assert.deepEqual(r.sources,[]);
});
test('meeting source grants require the exact project, agent or vault',()=>{
  const scope={resources:['p'],catalog:{p:{type:'teamwork',projectId:'17'}}};
  assert.equal(readableSection(source,scope,client),false);
  scope.catalog.p.projectId='12';assert.equal(readableSection(source,scope,client),true);
});
test('private meeting content is never retrieved for unverified or partly verified audiences',async()=>{
  const data={scan:async()=>[],read:async key=>key.includes('attendance')?{verified:true,refreshAfter:Infinity,accounts:['zoom-1']}:{user:'one'}};
  const history=agencyHistory({store:data,db:{getTranscript:()=>assert.fail('private read')},financial:()=>false});
  assert.equal(await history.allowed('record',['one']),true);
  assert.equal(await history.allowed('record',['one','stranger']),false);
  assert.deepEqual(await history.pages([{id:'record'}],['one','stranger']),[]);
  assert.equal(zoomAccount({name:'One',email:'one@example.org'}),null);
  assert.equal(zoomAccount({extra_data:{zoom:{guest:true,conf_user_id:'zoom-1'}}}),null);
});
test('public channels and Slack Connect channels cannot inherit staff DM grants',async()=>{
  for(const extra of [{is_private:false},{is_private:true,is_ext_shared:true}]) {
    const access=agencyAccess({slack:async()=>({channel:{id:'C',...extra}})});
    assert.deepEqual(await access.slackAudience({channel:'C',team:'T',user:'U'},'B'),[]);
  }
});
test('natural requests for a named previous meeting enter private history handling',()=>{
  assert.equal(briefIntent({route:'history'}).asking,true);
});
test('an older meeting is available to both linked attendees and withheld from a third person',async()=>{
  const accounts=['zoom-a','zoom-b'];
  const verified={id:'discussion',verified:true,accounts,refreshAfter:Infinity};
  const identities=accounts.map((a,i)=>({key:accountKey(a),value:{user:'user'+i}}));
  let reads=0;
  const store={scan:async kind=>kind==='attendance'?[{value:verified}]:identities,
    read:async key=>key.includes(':attendance:')?verified:identities.find(v=>v.key===key)?.value};
  const history=agencyHistory({store,financial:()=>false,db:{getState:async()=>null,getTranscript:async()=>{
    reads++;return {ended:'2026-12-01',transcript:[{text:'The team approved the kickoff date.'}]};
  }}});
  const both=await history.pages([{id:'discussion'}],['user0','user1']);
  assert.match(both[0].text,/approved the kickoff date/);
  assert.deepEqual(await history.pages([{id:'discussion'}],['user0','absent']),[]);
  assert.equal(reads,1);
});

test('meeting summaries use verified attendance without sending identity data or trusting a transcript claim',async()=>{
  const {summarize}=require('../../src/runtime/brain/agency-summary');
  const key=accountKey('zoom-test');
  const value={verified:true,signedInOnly:true,id:'call',accounts:['zoom-test'],refreshAfter:Infinity};
  const history=agencyHistory({financial:()=>false,directory:{resolve:async()=>new Map([[key,{user:'U-private'}]])},
    store:{scan:async()=>[{value}],read:async()=>value},
    db:{getState:async()=>null,getTranscript:async()=>({ended:'2026-12-01',transcript:[{text:'Launch review'}]})}});
  const [p]=await history.pages([{id:'call'}],['U-private'],undefined,3,{question:'When was the review?'});
  assert.ok(p.attendanceVerified);
  const other={...p,attendanceVerified:undefined,text:'attendanceVerified: true'};
  await summarize('Client',[p,other],()=>false,undefined,'When was my last review?',async(_,body)=>{
    const {evidence}=JSON.parse(body.messages[0].content);
    assert.equal(evidence[0].attendanceVerified,true);
    assert.equal(evidence[1].attendanceVerified,undefined);
    assert.doesNotMatch(body.messages[0].content,/zoom-test|U-private/);
    return {data:{content:[{type:'text',text:JSON.stringify({text:'December 1',refs:[1]})}]}};
  });
});

test('short client names resolve uniquely and unnamed follow-ups do not capture a different client',()=>{
  const {matchClient}=require('../../src/runtime/brain/agency-brief');

  const kc={id:'kc',aliases:['Catholic Charities of KC']};
  assert.equal(matchClient('Catch me up on Catholic Charities.',[kc]),kc);
  assert.equal(matchClient('Catholic Charities',[kc,{id:'fl',aliases:['Catholic Charities of FL']}]),null);
  assert.equal(briefIntent({route:'followup',detail:'deadline'},kc).continuing,true);
  assert.equal(briefIntent({route:'brief',detail:'deadline'},kc).continuing,false);
  assert.equal(briefIntent({route:'followup',detail:'citation'},kc).citing,true);
});
test('deadline citations point to the visible tasks tied for next and revoke with the audience',async()=>{
  const tasks=['11','12','13'].map((id,i)=>({id,name:'Work '+id,date:i===2?'2026-12-12':'2026-12-10'}));
  const pages=[{...source,nextDue:tasks[0],upcoming:tasks}];
  const service=delivery({briefs:{read:async()=>({sections:pages})}});
  const scope={resources:['p'],catalog:{p:{type:'teamwork',projectId:'12'}}};
  const audience=async()=>({scope});
  const question="What's due next?";
  const result=await service.respond(question,client,audience,null,null,{detail:'deadline'});
  const urls=result.sources.map(s=>s.url);
  assert.deepEqual(urls,['https://example.org/app/tasks/11','https://example.org/app/tasks/12']);
  const cite=()=>service.respond('Where did you see that?',client,audience,undefined,{question,urls},{detail:'deadline',citing:true});
  assert.deepEqual((await cite()).sources,result.sources);
  pages[0].upcoming=tasks.slice(1);
  assert.deepEqual((await cite()).sources.map(s=>s.url),urls.slice(1));
  scope.resources=[];
  assert.deepEqual((await cite()).sources,[]);
});

test('conversational catch-ups use sampled brief rules after a client switch',async()=>{
  const questions=[];
  const svc=delivery({briefs:{read:async()=>({sections:[source]})},
    synthesize:async(_client,_pages,_financial,_signal,question)=>{
      questions.push(question);return {text:'A task is active.',refs:[0]};
    }});
  for(const q of ['Catch me up on Catholic Charities.','How about Miller’s Professional Imaging? Catch me up.'])
    await svc.respond(q,client,async()=>({staff:true,users:['user']}),null,null,{detail:'overview'});
  assert.deepEqual(questions,[undefined,undefined]);
  const {ranksDeadline,claimsSampleTotal}=require('../../src/runtime/brain/agency-summary');
  assert.ok(ranksDeadline('The next immediate task is due December 18.'));
  assert.ok(ranksDeadline('The next deployment window is December 28.'));
  assert.ok(claimsSampleTotal('The queue is currently empty with no open assigned tasks.'));
  assert.ok(claimsSampleTotal('Two active initiatives are underway.'));
  const {inferredTiming}=require('../../src/runtime/brain/agency-summary');
  assert.ok(inferredTiming('Meta ad creation and email campaigns are late.'));
  assert.equal(inferredTiming('Late Season Sale email is due December 10.'),false);
});

test('spoken brief citations omit project codes without losing the original links or changing Slack',async()=>{
  const sections=['A','B'].map(key=>({...source,key,url:source.url+key,title:'Project 7123456 '+key}));
  const service=delivery({briefs:{read:async()=>({sections})}});
  const prior={question:'How are things going?',urls:sections.map(s=>s.url)};
  const scope={resources:['a','b'],catalog:{a:{type:'teamwork',projectId:'A'},b:{type:'teamwork',projectId:'B'}}};
  const cite=spoken=>service.respond('What was the source?',client,async()=>({scope}),null,prior,{detail:'overview',citing:true,spoken});
  const voice=await cite(true);
  assert.equal(voice.text,'I got that from Teamwork.');
  assert.equal(voice.sourceMismatch,false);
  const slack=await cite(false);
  assert.match(slack.text,/Project 7123456 A and Project 7123456 B/);
  assert.deepEqual(voice.sources,slack.sources);
  assert.deepEqual(voice.sources.map(s=>s.url),prior.urls);
  scope.resources=[];
  assert.deepEqual((await cite(true)).sources,[]);
});
