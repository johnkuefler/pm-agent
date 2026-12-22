'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const {project,query,githubClient}=require('../../src/integrations/github-activity');
const {activitySync,repoKey,signalKey,resource}=require('../../src/runtime/brain/github-sync');
const {githubAnswers,requested,rosterRevision,select}=require('../../src/runtime/brain/github-answers');
const {identity}=require('../../src/runtime/brain/semantic-passages');
const {semanticSync}=require('../../src/runtime/brain/semantic-sync');
const {voiceLookup}=require('../../src/surfaces/meeting/live-lookup');
const {agencyDelivery}=require('../../src/runtime/brain/agency-delivery');
const {verifySlackRequest}=require('../../src/runtime/source-attestation');
const financial=s=>s.includes('budget');
const repo={id:42,node:'foo',fullName:'Org/abc-shop',owner:10};
const date='2026-12-12T12:24:00Z',sha='a'.repeat(40);
const node={id:'foo',databaseId:42,nameWithOwner:repo.fullName,owner:{databaseId:10},
  refs:{nodes:[{name:'dev',target:{history:{nodes:[{committedDate:date,oid:sha,messageHeadline:'Improve checkout'}]}}}]},
  releases:{nodes:[{tagName:'v1',publishedAt:date},{isDraft:true,tagName:'hidden',publishedAt:date}]},
  deployments:{nodes:[{environment:'dev',databaseId:33,commitOid:sha,createdAt:date,latestStatus:{state:'SUCCESS',createdAt:date}}]},
  pullRequests:{nodes:[{number:1,title:'Improve checkout',baseRefName:'dev',state:'MERGED',mergedAt:date,
    reviews:{nodes:[{state:'APPROVED',submittedAt:date}]}}]},
  issues:{nodes:['budget','https://evil.invalid','password: bad','test@mail.example'].map((title,n)=>({number:n+1,title,updatedAt:date}))}};
const runs=[{id:3,repository:{id:42},updated_at:date,conclusion:'success',name:'CI',head_sha:sha}];
const decision={route:'knowledge',sources:['github']};
const ctx={team:'T1',direct:true,users:['U1']};
const question='What changed in Alpha Big Co?';
test('a provider mention cannot override a client alias or switch repositories in a follow-up',()=>{
  const special={fullName:'Org/.github'},similar={fullName:'Org/abcdef-shop'};
  const repos=[special,similar,repo],client={name:'Alpha Big Co',aliases:['ABC']};
  assert.deepEqual(select(repos,'What changed in the Alpha Big Co Shopify theme on GitHub lately?',client),[repo]);
  assert.deepEqual(select(repos,'Check GitHub again',null,{keys:[identity(resource(repo))]}),[repo]);
  assert.deepEqual(select(repos,'What changed in Org/.github?',null),[special]);
  assert.deepEqual(select(repos,'Check Org/ABC-Shop.',null),[repo]);
});
const signal=AbortSignal.timeout(20000);
const logger={info(){},warn(){}};
function fixture(){
  const state=new Map();
  const store={read:async k=>state.get(k),scan:async()=>[],update:async(k,f)=>{
    const n=f(state.get(k));if(n)state.set(k,n);return {changed:!!n,value:state.get(k)};
  }};
  const policy={owner:10,team:'T1',users:{U1:{id:9,login:'ada',repos:[42]}},zoom:true};
  const app={owner:10,secret:'secret'};
  const f={store,stamp:Date.now(),policy,rows:[repo],batches:0,grants:0,asked:[],evidence:[],keys:[]};
  const client={token:async()=>({value:'test'}),list:async()=>f.rows,batch:async group=>{
    f.batches++;return group.map(r=>project(r,node,runs,financial));
  },request:async path=>{
    if(path==='/repos/Org/abc-shop')return {id:42,owner:{id:10},full_name:repo.fullName};
    assert.equal(path,'/repos/Org/abc-shop/collaborators/ada/permission');
    f.grants++;
    return {permission:f.revoked?'none':'read',user:{id:f.wrong?99:9,login:'ada'}};
  }};
  const github=activitySync({app,client,store,policy,financial,logger,now:()=>f.stamp});
  const briefs={warm:async()=>{},client:q=>[question,'Alpha Big Co'].includes(q)?{id:1,name:'Alpha Big Co',aliases:['ABC']}:null,
    currentSections:async sections=>sections.map(s=>({...s,text:'Updated cart task'})),
    read:async()=>({sections:[{type:'teamwork',key:1,title:'Project',text:'Check the cart',at:f.stamp,url:'https://example.com/app/projects/1'}]})};
  const service=githubAnswers({github,policy,financial,briefs,semantic:{activity:async keys=>{f.keys.push(keys);return [];}},
    synthesize:async(_,e,gate,s,q)=>{f.asked.push(q);f.evidence=e;await f.during?.();return {text:'The checkout changed on dev.',refs:
      !f.partial && e.at(-1).type==='teamwork'?[0,e.length-1]:[0]};}});
  return Object.assign(f,{github,service,briefs,client,ask:(aud=async()=>ctx,d=decision)=>service.respond(question,d,null,aud,signal)});
}
test('minimal GraphQL projection, resource identity, safe links and all activity kinds',()=>{
  assert.doesNotMatch(query(false),/history\(|releases\(/);
  assert.doesNotMatch(query(true),/\b(body|diff|email|files|logs)\b/);
  const r=project(repo,node,runs,financial);
  assert.equal(r.rows.length,10);
  assert.doesNotMatch(JSON.stringify(r.rows),/evil|password|budget|test@mail|hidden/);
  for(const type of ['commit','workflow run','PR #1','review','deployment','issue #','release'])assert.ok(r.rows.some(v=>v.text.includes(type)));
  assert.throws(()=>project(repo,{...node,owner:{databaseId:20}},runs,financial));
  assert.notEqual(identity(resource(repo)),identity(resource({...repo,owner:20})));
});
test('installation refuses extra write scope, suspension and a different organization',async()=>{
  const pem=crypto.generateKeyPairSync('rsa',{modulusLength:2048}).privateKey;
  for(const overrides of [{suspended_at:date},{permissions:{issues:'write'}},{account:{id:11}}]){
    const app={owner:10,org:'Org',app:1,pem};
    const api=githubClient(app,financial,{request:async()=>({data:{account:{id:10},app_id:1,id:2,permissions:{issues:'read'},...overrides}})});
    await assert.rejects(api.list(signal),/installation scope/);
  }
});
test('signed webhook is only an invalidation, duplicate and foreign notifications cannot introduce facts',async()=>{
  const f=fixture();await f.github.refresh(signal);await f.github.refresh(signal);assert.equal(f.batches,1);
  for(const owner of [22,10]){
    const raw=Buffer.from(JSON.stringify({repository:{id:42,owner:{id:owner}},body:'untrusted text'}));
    const sig='sha256='+crypto.createHmac('sha256','secret').update(raw).digest('hex');
    assert.equal(await f.github.webhook(Buffer.from('wrong'),sig),false);
    await f.github.webhook(raw,sig);await f.github.webhook(raw,sig);
    assert.doesNotMatch(JSON.stringify(await f.store.read(signalKey(10))),/untrusted/);
    await f.github.refresh(signal);assert.equal(f.batches,owner===10?2:1);
  }
  f.stamp+=3600001;await f.github.refresh(signal);assert.equal(f.batches,3);
});
test('semantic sync embeds once, preserves an unchanged revision and prunes removed grants',async()=>{
  const f=fixture(),index=new Map();
  const vectors={list:async()=>[...index.values()],touch:async()=>{},replace:async r=>index.set(r.key,r),remove:async rows=>rows.forEach(r=>index.delete(r.key))};
  const run=semanticSync({github:f.github,store:f.store,agency:()=>false,embed:async parts=>parts.map(()=>[1]),vectors,financial,logger,now:()=>f.stamp});
  await f.github.refresh(signal);
  assert.equal((await run(new Map(),null,signal)).indexed,1);
  assert.ok(index.get(identity(resource(repo))).chunks.length);
  f.stamp+=3600001;await f.github.refresh(signal);
  assert.equal((await run(new Map(),null,signal)).indexed,0);
  f.rows=[];f.stamp+=3600001;await f.github.refresh(signal);
  assert.equal((await run(new Map(),null,signal)).removed,1);
  assert.equal(index.size,0);
});
test('unknown users, cross-workspace, unauthorized Zoom listeners and unapproved channels never search',async()=>{
  const f=fixture();await f.github.refresh(signal);
  for(const c of [{...ctx,users:[]},{...ctx,team:'T2'},{...ctx,direct:false,channel:'C1'},
    {...ctx,direct:false,spoken:true,users:['U1','U2']},{...ctx,users:['U2']}]){
    assert.equal((await f.ask(async()=>c)).sources.length,0);
  }
  f.policy.users.U1.repos=[];
  assert.equal((await f.ask()).sources.length,0);
  assert.equal(f.keys.length,0);assert.equal(f.asked.length,0);
});
test('staff DM permission needs the same verified requester twice and never grants shared access',async()=>{
  const f=fixture();await f.github.refresh(signal);
  f.policy.staffDms=true;
  const dm={team:'T1',direct:true,requester:'U2',users:['U2']};
  for(const invalid of [{users:[]},{requester:'U3'},{users:['U2','U3']},{team:'T2'},{spoken:true},{direct:false,channel:'C1'}]){
    const result=await f.ask(async()=>({...dm,...invalid}));
    assert.equal(result.sources.length,0);
  }
  assert.equal(f.keys.length,0);
  let checks=0;
  const ok=await f.ask(async()=>{checks++;return dm;});
  assert.equal(checks,2);assert.equal(ok.sources.length,1);assert.equal(f.grants,0);
  checks=0;
  const revoked=await f.ask(async()=>++checks===1?dm:{...dm,users:[]});
  assert.equal(revoked.sources.length,0);
  f.client.request=async()=>({id:99,owner:{id:10},full_name:repo.fullName});
  assert.equal((await f.ask(async()=>dm)).sources.length,0);
});
test('spoken verification without a project never falls through to a portfolio search',async()=>{
  const f=fixture();await f.github.refresh(signal);
  const audience=async()=>({...ctx,direct:false,spoken:true});
  const request={...decision,route:'knowledge',detail:'verify',sources:['github']};
  const answer=await f.service.respond('Can you check that in GitHub?',request,null,audience,signal);
  assert.equal(answer.sources.length,0);
  assert.equal(f.keys.length,0);
  assert.equal(f.asked.length,0);
  assert.equal((await f.service.respond('Please verify abc-shop',request,null,audience,signal)).sources.length,1);
});

test('approved shared destinations still require live individual repo access',async()=>{
  const f=fixture();await f.github.refresh(signal);
  Object.assign(f.policy,{channels:['C1'],staffDms:true});
  for(const destination of [{channel:'C1'},{spoken:true}]){
    const audience={...ctx,direct:false,...destination};
    f.revoked=false;
    assert.equal((await f.ask(async()=>audience)).sources.length,1);
    assert.equal((await f.ask(async()=>({...audience,users:['U1','U2']}))).sources.length,0);
    f.revoked=true;
    assert.equal((await f.ask(async()=>audience)).sources.length,0);
  }
});
test('staff cannot use the private sponsor feed or an expired temporary grant',async()=>{
  const f=fixture();await f.github.refresh(signal);
  Object.assign(f.policy,{staffDms:true,bootstrapOwner:9,until:Date.now()+60000});
  const dm=async()=>({team:'T1',direct:true,requester:'U2',users:['U2']});
  const [r]=await f.github.catalog();
  f.github.client=null;
  f.github.catalog=async()=>[{...r,bootstrap:9}];
  assert.equal((await f.ask(dm)).sources.length,1);
  f.policy.until=0;
  assert.equal((await f.ask(dm)).sources.length,0);
  f.github.catalog=async()=>[{...r,sponsor:'U1',team:'T1'}];
  assert.equal((await f.ask(dm)).sources.length,0);
});
test('changed GitHub identity or revoked access blocks retrieval and audience drift blocks delivery',async()=>{
  for(const change of ['wrong','revoked','during','audience','stale','revision','removed']){
    const f=fixture();await f.github.refresh(signal);f[change]=true;
    f.during=async()=>{
      if(change==='during')f.revoked=true;
      if(change==='stale')f.stamp+=7200001;
      if(change==='revision')await f.store.update(repoKey(10,42),v=>({...v,revision:'new'}));
      if(change==='removed'){f.rows=[];f.stamp+=3600001;await f.github.refresh(signal);}
    };
    const result=await f.ask(async()=>change==='audience'&&f.asked.length?{...ctx,users:['U2']}:ctx);
    assert.equal(result.sources.length,0,change);assert.doesNotMatch(result.text,/checkout|abc-shop/);
    if(['wrong','revoked'].includes(change))assert.equal(f.asked.length,0);
  }
});
test('a source-specific knowledge follow-up stays inside the previously cited repository',async()=>{
  const f=fixture();await f.github.refresh(signal);
  const prior=await f.ask();
  const original=f.github.catalog;
  f.policy.users.U1.repos='all';
  f.github.catalog=async()=>[...await original(),{...repo,id:12,fullName:'Org/different-shop'}];
  const result=await f.service.respond('Which commit was the date format one?',decision,prior.briefTurn,async()=>ctx,signal);
  assert.deepEqual(f.keys.at(-1),[identity(resource(repo))]);
  assert.equal(result.sources.length,1);
  f.policy.users.U1.repos=[12];
  const blocked=await f.service.respond('What about that commit?',decision,prior.briefTurn,async()=>ctx,signal);
  assert.equal(blocked.sources.length,0);
  assert.equal(f.keys.length,2);
});
test('an authorized DM can combine shared Teamwork and GitHub evidence',async()=>{
  const f=fixture();await f.github.refresh(signal);
  const result=await f.ask(undefined,{...decision,sources:['github','teamwork']});
  assert.equal(result.sources.length,2);assert.equal(f.grants,2);
  assert.ok(f.evidence.some(s=>s.type==='teamwork'));assert.ok(f.evidence.some(s=>s.type==='github'));
  assert.equal(requested({route:'followup',sources:['wiki']},result.briefTurn),false);
});
const overview={route:'brief',detail:'overview',sources:[]};
test('broad project questions combine fresh permitted tasks and GitHub, including an elliptical comparison',async()=>{
  const f=fixture();await f.github.refresh(signal);
  const audience=async()=>({team:'T1',spoken:true,users:['U1'],projects:['1']});
  assert.ok(f.service.overview(overview));
  assert.ok(!f.service.overview({...overview,sources:['teamwork']}));
  assert.ok(!f.service.overview({...overview,detail:'deadline'}));
  const result=await f.ask(audience,overview);
  assert.equal(result.sources.length,2);
  assert.equal(f.evidence.at(-1).text,'Updated cart task');
  assert.ok(!requested({route:'followup',detail:'deadline',sources:[]},result.briefTurn));
  const follow=await f.service.respond('Do those two line up?',{route:'followup',sources:['github','teamwork']},
    result.briefTurn,audience,signal);
  assert.equal(follow.sources.length,2);
  f.partial=true;
  assert.deepEqual((await f.ask(audience,overview)).sources,[]);
});
test('spoken attribution reopens both records without inventing a new answer or losing GitHub',async()=>{
  const f=fixture();await f.github.refresh(signal);
  const audience=async()=>({...ctx,spoken:true,direct:false,projects:['1']});
  const first=await f.ask(audience,overview);
  const decision={route:'followup',sources:[],detail:'citation'};
  assert.ok(requested(decision,first.briefTurn));
  const cite=()=>f.service.respond('How do you know?',decision,first.briefTurn,audience,signal);
  const reply=await cite();
  assert.match(reply.text,/GitHub/);
  assert.match(reply.text,/Teamwork/);
  assert.deepEqual(reply.sources,first.sources);
  assert.equal(f.asked.length,1);
  f.revoked=true;
  assert.deepEqual((await cite()).sources,[]);
});
test('advice and verification keep the original cross-source topic through multiple turns',async()=>{
  const f=fixture();await f.github.refresh(signal);
  const audience=async()=>({...ctx,spoken:true,direct:false,projects:['1']});
  let result=await f.ask(audience,overview);
  for(const [latest,detail] of [['What would you do about that?','advice'],['What makes you say that?','verify']]){
    const decision={route:'followup',sources:[],detail};
    assert.ok(requested(decision,result.briefTurn));
    result=await f.service.respond(latest,decision,result.briefTurn,audience,signal);
    assert.equal(result.sources.length,2);
    assert.equal(result.briefTurn.anchor,question);
    assert.equal(f.asked.at(-1).latestQuestion,latest);
    assert.equal(f.asked.at(-1).previousReply,result.text);
    assert.equal(f.asked.at(-1).spoken,true);
  }
  assert.equal(f.asked.at(-1).originalQuestion,question);
  assert.equal(requested({route:'followup',sources:['fleet'],detail:'advice'},result.briefTurn),false);
});
test('background is scoped, bounded, financially screened and meeting access rechecked even if uncited',async()=>{
  const f=fixture();await f.github.refresh(signal);
  const read=f.briefs.read;
  const page=type=>({type,key:type,text:'context',url:'https://example.com/'+type,title:type});
  f.briefs.read=async()=>({meetings:[{id:'meeting'}],sections:[...(await read()).sections,page('wiki'),page('fleet'),page('wiki')]});
  let allowed=true;
  const history={pages:async()=>[page('meeting')],allowed:async()=>allowed};
  const service=githubAnswers({...f,history,financial,synthesize:async(_,pages)=>{
    f.input=pages.map(p=>p.type);
    return {text:'Scoped update',refs:[0,pages.length-1]};
  }});
  const audience=async()=>({team:'T1',workspace:'T1',spoken:true,users:[]});
  const ask=a=>service.respond(question,overview,null,a,signal);
  assert.equal((await ask(audience)).sources.length,2);
  assert.deepEqual(f.input.slice(-4),['wiki','fleet','meeting','teamwork']);
  allowed=false;
  assert.equal((await ask(audience)).sources.length,0);
  assert.equal((await ask(async()=>({team:'T1',spoken:true,users:['U1'],projects:['1']}))).sources.length,2);
  assert.deepEqual([...new Set(f.input)],['github','teamwork']);
  f.briefs.read=async()=>({sections:[...(await read()).sections,{...page('wiki'),text:'budget'}]});
  await ask(audience);
  assert.ok(!f.input.includes('wiki'));
});
test('no client guesses, ambiguous aliases, unauthorized tasks or stale audience on a combined answer',async()=>{
  for(const mode of ['unknown','ambiguous','wrong project','changed','failed read','revoked']){
    const f=fixture();await f.github.refresh(signal);
    const audience={team:'T1',spoken:true,users:['U1'],projects:[mode==='wrong project'?'2':'1']};
    if(mode==='unknown')f.briefs.client=()=>null;
    if(mode==='ambiguous')f.briefs.clients=()=>[{id:2,name:'Another',aliases:['ABC']}];
    if(mode==='changed')f.during=()=>{audience.projects=[];};
    if(mode==='revoked')f.during=()=>{f.revoked=true;};
    if(mode==='failed read')f.briefs.currentSections=async()=>{throw Error();};
    const result=await f.ask(async()=>({...audience}),overview);
    assert.deepEqual(result.sources,[],mode);
    if(!['changed','revoked'].includes(mode))assert.equal(f.asked.length,0,mode);
  }
});
test('one signed participant may receive a time-limited operator share only for this bot and recording',async()=>{
  const {githubAudience}=require('../../src/runtime/brain/github-audience');
  const {applyParticipantEvent}=require('../../src/surfaces/meeting/participant-audio');
  const {keyFor}=require('../../src/runtime/collaboration-store');
  for(const mode of ['approved','unsigned','foreign','additional','recording','room','participant','expired','rejoined','revoked','other repo','during']){
    const f=fixture(),now=Date.now(),session={voiceRoster:new Map()};
    const current=session.voiceRoster;current.fromAdmission=true;
    const admit=(id,time)=>applyParticipantEvent(session,{event:'participant_events.join',data:{recording:{id:'rec'},
      data:{timestamp:{absolute:new Date(time).toISOString()},participant:{id,extra_data:{zoom:{guest:true}}}}}},null,mode!=='unsigned');
    admit('8',now-5000);
    if(mode==='additional')admit('9',now-3000);
    if(mode==='rejoined')admit('8',now);
    const grant={sponsor:'U1',room:mode==='room'?'other':'room',issued:now-2000,expires:mode==='expired'?now-1:now+60000,
      repo:mode==='other repo'?99:42,participant:mode==='participant'?'3':'8',recording:mode==='recording'?'rec2':'rec'};
    await f.store.update(keyFor('githubshare','bot'),()=>grant);
    const meeting={origin:{direct:true,user:'U1',team:'T1'},room:{id:'room'},bot:'bot'};
    const scope={resources:['p'],catalog:{p:{type:'teamwork',projectId:1}}};
    await f.github.refresh(signal);
    if(mode==='revoked')f.revoked=true;
    if(mode==='during')f.during=()=>admit('10',Date.now());
    const aud=()=>githubAudience({current,scope,meeting,bot:mode==='foreign'?'other':'bot',store:f.store});
    const result=await f.ask(aud,overview);
    assert.equal(result.sources.length,mode==='approved'?2:0,mode);
    assert.equal(current.get('8').human,false);
  }
});
test('signed Slack DM, event retry, cited reply and scoped follow-up use the same topic',async t=>{
  for(const env of ['NORA_AGENCY_BRIEFS','NORA_KNOWLEDGE_ENABLED']){
    const old=process.env[env];process.env[env]='1';t.after(()=>{if(old==null)delete process.env[env];else process.env[env]=old;});
  }
  const f=fixture(),sent=[];await f.github.refresh(signal);
  const service=agencyDelivery({github:f.service,briefs:f.briefs,store:f.store,workspace:()=>ctx.team,
    serialize:(_,fn)=>fn(),botId:()=> 'B',access:{slackAudience:async()=>ctx.users},post:async(_,msg)=>{sent.push(msg);return {ok:true};}});
  for(const [i,text] of [question,'And is that live?'].entries()){
    const event={type:'message',channel_type:'im',channel:'D1',user:'U1',text,ts:(Date.now()/1000+i).toFixed(6)};
    const body={event,event_id:'Ev'+i,team_id:'T1'},timestamp=String(Math.floor(Date.now()/1000)),rawBody=JSON.stringify(body);
    const signature='v0='+crypto.createHmac('sha256','key').update('v0:'+timestamp+':'+rawBody).digest('hex');
    const proof=verifySlackRequest({body,rawBody,timestamp,signature,signingSecret:'key'}).attestation;
    await require('../helpers/appraised')(event,i?'followup':'knowledge','ordinary',{sources:i?[]:['github']});
    assert.equal(await service.inbound(body,null),false);
    for(let n=0;n<2;n++)assert.equal(await service.inbound(body,proof),true);
  }
  assert.equal(sent.length,2);assert.match(sent[0],/https:\/\/github.com\/Org\/abc-shop/);
  assert.deepEqual(f.asked[1],{previousQuestion:question,latestQuestion:'And is that live?'});
});
test('workspace GitHub answers use the installation and keep checking repository identity',async()=>{
  const f=fixture();
  await f.github.refresh(signal);
  const audience=async()=>({users:[],team:'T1',workspace:'T1',spoken:true});
  assert.ok((await f.ask(audience)).sources.length);
  assert.equal(f.grants,0);
  f.client.request=async()=>({id:777,owner:{id:10},full_name:repo.fullName});
  assert.deepEqual((await f.ask(audience)).sources,[]);
  assert.deepEqual((await f.ask(async()=>({...await audience(),team:'elsewhere'}))).sources,[]);
});
test('Zoom bridge uses checked evidence and discards an answer if a guest enters',async()=>{
  for(const join of [true,false]){
    const f=fixture(),sent=[],people=new Map([['1',{stableId:'a',present:true,joinedAt:1}]]);
    people.fromAdmission=true;
    await f.github.refresh(signal);
    if(join)f.during=()=>people.set('2',{present:true});
    const live=voiceLookup({store:f.store,bot:'bot',available:()=>true,scopeNow:()=>({revision:rosterRevision(people)}),
      appraisal:()=>decision,send:e=>sent.push(e),references:async()=>'',logger,
      answer:o=>f.service.respond(o.question,o.decision,null,async()=>({...ctx,direct:false,spoken:true}),o.signal)});
    live.hear({type:'session.input_transcript.delta',delta:question,start_ms:0,end_ms:500});
    await live.delegate({delegation:{id:'q',target:'client'}});
    assert.equal(sent.some(s=>s.content?.includes('checkout changed')),!join);
    assert.doesNotMatch(JSON.stringify(sent),/github.com/);
  }
});
