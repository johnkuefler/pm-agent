'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createHmac}=require('node:crypto');
const {verifySlackRequest}=require('../../src/runtime/source-attestation');
const {keyFor}=require('../../src/runtime/collaboration-store');
const {historyDirectory,enroll,directoryKey}=require('../../src/runtime/brain/history-directory');
const {agencyHistory,zoomAccount}=require('../../src/runtime/brain/agency-history');
const {agencyBriefs,meetingClient,registryKey,briefKey,briefState}=require('../../src/runtime/brain/agency-brief');
const {agencyDelivery}=require('../../src/runtime/brain/agency-delivery');
const {accountKey}=require('../../src/runtime/brain/agency-access');
const {emailHash}=require('../../src/integrations/staff-directory');
const {clientPrep,request}=require('../../src/surfaces/slack/client-prep');
const {assignments}=require('../../src/surfaces/slack/assignments');
const financial=s=>/salary|\$/.test(s);
const account='a'.repeat(22),email='pm@limelightmarketing.com',hash=emailHash(email);
const client={id:'cc',name:'Creative Candles',aliases:['Creative Candles','CC'],vaults:['cc'],agents:[{slug:'cc'}],projects:[{id:'11',name:'CC website'}]};
function memory(){
  const data=new Map();
  return {data,read:async k=>data.get(k),update:async(k,fn)=>{
    const value=fn(data.get(k));if(value)data.set(k,value);
    return {value:data.get(k),changed:!!value};
  },scan:async kind=>[...data].filter(([k])=>k.startsWith('collab:'+kind+':')).map(([key,value])=>({key,value}))};
}
function people(){
  const store=memory(),access={verifiedStaff:async()=>[{hash,person:{id:7}}]};
  const staff={workspace:'T1',ids:{U1:{hash,person:7}}};
  const directory=historyDirectory({store,access,workspace:()=>staff.workspace});
  return {store,access,staff,directory,pairs:[[email,account]]};
}
test('read-only enrollment checks exact staff directory, does not create task links and revalidates the mailbox',async()=>{
  const f=people();
  assert.equal(await enroll(f),1);assert.equal(f.store.data.size,0);
  await enroll({...f,apply:true});assert.equal(await f.store.read(accountKey(account)),undefined);
  assert.ok(!JSON.stringify(await f.store.read(directoryKey)).includes(account));
  assert.deepEqual(await f.directory.audience([account],'T1'),['U1']);
  assert.deepEqual(await f.directory.audience([account,'guest'],'T1'),[]);
  assert.deepEqual(await f.directory.audience([account],'T2'),[]);
  f.access.verifiedStaff=async()=>[{hash:'changed',person:{id:7}}];
  assert.deepEqual(await f.directory.audience([account],'T1'),[]);
  await assert.rejects(enroll({...f,apply:true}));
});
test('conflicting binding, duplicates, revoked staff and unsigned Zoom events cannot authorize history',async()=>{
  const f=people();
  assert.equal(zoomAccount({extra_data:{zoom:{conf_user_id:account}}}),null);
  assert.equal(zoomAccount({is_bot:true,extra_data:{zoom:{guest:false,conf_user_id:account}}}),null);
  await assert.rejects(enroll({...f,pairs:f.pairs.concat(f.pairs)}));
  await enroll({...f,apply:true});
  f.store.data.set(accountKey(account),{team:'T1',user:'U2'});
  await assert.rejects(enroll(f));
  assert.deepEqual(await f.directory.audience([account],'T1'),[]);
  f.store.data.delete(accountKey(account));f.access.verifiedStaff=async()=>null;
  assert.deepEqual(await f.directory.audience([account],'T1'),[]);
});
test('only verified attendees can retrieve the actual meeting, including after revocation and deletion',async()=>{
  const f=people();await enroll({...f,apply:true});
  let reads=0,deleted=false;
  f.store.data.set(keyFor('attendance','a'),{id:'a',verified:true,signedInOnly:true,accounts:[account],refreshAfter:Infinity});
  const history=agencyHistory({...f,financial,db:{getState:async()=>({bot_id:'a',deleted}),getTranscript:async()=>{
    reads++;return {bot_id:'a',ended:'2026-12-01',transcript:[{text:'The approval was confirmed.'}]};
  }}});
  assert.deepEqual(await history.pages([{id:'a'}],['U1','U2']),[]);assert.equal(reads,0);
  assert.equal((await history.pages([{id:'a'}],['U1'])).length,1);
  deleted=true;
  assert.deepEqual(await history.pages([{id:'a'}],['U1']),[]);
  assert.equal(await history.allowed('a',['U1']),false);assert.equal(reads,1);
});
test('ambiguous abbreviations require corroboration and mixed-client calls stay separate',()=>{
  const list=[client,{...client,id:'2',aliases:['CC','Ceramic Craft'],projects:[{name:'CC packaging'}]}];
  assert.equal(meetingClient('CC weekly',list),null);
  assert.equal(meetingClient('CC website weekly',list).id,'cc');
  assert.equal(meetingClient('Creative Candles / Ceramic Craft',list),null);
  assert.equal(meetingClient('CC website and packaging',list),null);
});
test('a shared project alone does not permit Zoom listeners to read private meeting notes',async()=>{
  const scope={resources:['p'],catalog:{p:{type:'teamwork',projectId:'11'}}};
  const service=agencyDelivery({financial,briefs:{read:async()=>({sections:[{type:'teamwork',key:'11'}],meetings:[{id:'m'}]})},
    history:{linked:async()=>true,pages:async()=>assert.fail('private lookup')}});
  const r=await service.respond('what did we decide in the last meeting?',client,async()=>({scope,staff:false,users:['U1']}),null,null,{route:'history'});
  assert.equal(r.sources.length,0);
});
test('partial summaries retry with backoff, replace the fallback and resume hourly refresh',async t=>{
  let stamp=Date.now(),invalid=true;
  const store=memory(),key=briefKey('cc');
  store.data.set(registryKey,{format:2,clients:[{...client,vaults:[],agents:[]}],updated:stamp});
  const original=process.env.TEAMWORK_BASE_URL;process.env.TEAMWORK_BASE_URL='https://example.com';
  t.after(()=>{if(original===undefined)delete process.env.TEAMWORK_BASE_URL;else process.env.TEAMWORK_BASE_URL=original;});
  t.mock.method(require('axios'),'post',async()=>({data:{content:[{type:'text',text:JSON.stringify({text:'Release is in review.',refs:[invalid?4:1]})}]}}));
  const brief=agencyBriefs({store,financial,now:()=>stamp,twGet:async()=>({tasks:[{id:42,name:'Release',status:'in review',isPrivate:false,tasklistId:4}],included:{tasklists:{4:{projectId:'11',isPrivate:false}}}})});
  await brief.tick();const first=await store.read(key);
  assert.equal(first.status,'degraded');assert.equal(first.next-stamp,180000);
  assert.equal((await brief.health()).degraded,1);
  stamp=first.next;await brief.tick();const retry=await store.read(key);
  assert.equal(retry.next-stamp,360000);
  stamp=retry.next;invalid=false;store.data.get(registryKey).historyAt=stamp;await brief.tick();
  const good=await store.read(key);
  assert.equal(good.status,'healthy');assert.equal(good.next-stamp,3600000);
  assert.equal(briefState(good,stamp+7200000),'failed');
  const empty={sections:[],updated:stamp,unconfigured:true};
  assert.equal(briefState(empty,stamp),'unconfigured');
  assert.equal(briefState(empty,stamp+7200000),'failed');
  assert.equal(briefState({...empty,unconfigured:false},stamp),'failed');
  assert.equal((await brief.health()).healthy,1);
});
const q='Nora, get me ready for tomorrow’s Creative Candles meeting. Check <https://example.org/> too.';
function fixture(){
  const now=Date.now(),event={type:'message',channel_type:'im',channel:'D1',user:'U1',ts:(now/1000).toFixed(6),text:q};
  const body={team_id:'T1',event_id:'E1',event},rawBody=JSON.stringify(body),timestamp=String(Math.floor(now/1000));
  const signature='v0='+createHmac('sha256','test').update('v0:'+timestamp+':'+rawBody).digest('hex');
  const source=verifySlackRequest({body,rawBody,timestamp,signature,signingSecret:'test'}).attestation;
  const make=type=>({type,key:type,title:type,url:'https://example.org/'+type,text:type+' proof reviewed',at:now});
  const jobs=[],rpc=[],f={allow:true,revision:'1',seen:[],bad:false};
  const agency={warm:async()=>{},clients:()=>[client],read:async()=>({meetings:[{id:'meeting'}]}),
    prepareSources:async()=>({sections:['teamwork','wiki','fleet'].map(make),missing:[]})};
  const prep=clientPrep({agency,financial,scopeNow:()=>({revision:f.revision,resources:['doc']}),
    history:{pages:async()=>f.allow?[make('meeting')]:[],allowed:async()=>f.allow},
    documents:{read:async()=>[{...make('confluence'),grant:'doc',revision:'1'}]},
    bridge:{ready:()=>true,run:fn=>fn(async cmd=>{rpc.push(cmd);return {...make('web'),links:[]};})},
    ask:async(_,d)=>{
      f.seen=d.evidence;
      return {points:d.evidence.slice(0,3).map(p=>({ref:p.ref,quote:f.bad?'made up':p.text,text:p.text})),question:'Who reviews the next proof?'};
    }});
  const service=assignments({prep,agency,requested:async()=>true,store:memory(),financial,enabled:()=>true,authorized:async()=>true,
    bind:async o=>({...o,team:'T1',request_ts:event.ts}),history:async()=>[event],queue:async j=>jobs.push({...j,connection_id:j.connectionId,tool_name:j.toolName})});
  return Object.assign(f,{jobs,rpc,event,service,send:async()=>service.handle(await require('../helpers/appraised')(event,'brief','prepare'),source)});
}
test('one signed DM produces one multi-source briefing, no private context sent to browser, rights rechecked on delivery',async()=>{
  const f=fixture();await Promise.all([f.send(),f.send()]);assert.equal(f.jobs.length,1);
  const job=f.jobs[0],result=await f.service.execute(job);
  assert.equal(f.seen.length,6);assert.match(result.text,/I’d ask/);
  assert.match(result.text,/\*Previous meeting, \d{4}-\d\d-\d\d\*/);
  assert.doesNotMatch(result.text,/example.org\/meeting/);
  assert.deepEqual(f.rpc,[{op:'webStart',urls:['https://example.org/']}]);
  const ready={...job,result,status:'done'};
  assert.ok(await f.service.validate(ready));f.allow=false;assert.equal(await f.service.validate(ready),false);
  f.allow=true;f.revision='2';assert.equal(await f.service.validate(ready),false);
  f.revision='1';f.event.edited={};assert.equal(await f.service.validate(ready),false);
});
test('missing attendance and made-up quotes produce only safe excerpts and a clear gap',async()=>{
  const f=fixture();f.allow=false;f.bad=true;
  await f.send();const result=await f.service.execute(f.jobs[0]);
  assert.match(result.text,/previous meeting/);assert.doesNotMatch(result.text,/made up|meeting proof|I’d ask/);
});
test('fallback cites the meeting date without exposing an operator-only API link',async()=>{
  const f=fixture();f.bad=true;await f.send();
  const result=await f.service.execute(f.jobs[0]);
  assert.match(result.text,/Previous meeting, .*meeting proof reviewed/);
  assert.doesNotMatch(result.text,/example.org\/meeting/);
});
test('staff can ask naturally without accidentally invoking a write, calendar or other task',()=>{
  for(const s of ['Get me ready for tomorrow’s Creative Candles meeting','Prep me for Creative Candles','Talking points for Creative Candles'])assert.ok(request(s,true));
  for(const s of ['yes','book my meeting','send meeting prep to Alex','upload a file before my meeting','read my password'])assert.equal(request(s),null);
});
test('prep binds live owners and dates to task links, skips quiet runs, reads past front matter and checks access again',async t=>{
  const base=process.env.TEAMWORK_BASE_URL;
  process.env.TEAMWORK_BASE_URL='https://example.com';
  t.after(()=>{if(base===undefined)delete process.env.TEAMWORK_BASE_URL;else process.env.TEAMWORK_BASE_URL=base;});
  const today=require('../../src/lib/scheduling').agencyCalendar().today;
  const row={isPrivate:false,tasklistId:4,status:'new',dueDate:today,assignees:[{id:8}]};
  const tasks=[{...row,id:10,name:'Review & launch'},{...row,id:11,name:'Restricted',isPrivate:true},
    {...row,id:12,name:'salary details'},{...row,id:13,name:'Hidden',tasklistId:5},
    {...row,id:14,name:'Done',status:'completed'},{...row,id:15,name:'Unsafe | <@U123>'},
    {...row,id:16,name:'Artwork proof',status:'blocked',assignees:[],dueDate:null}];
  const included={tasklists:{4:{projectId:'11',isPrivate:false},5:{projectId:'11',isPrivate:true}},users:{8:{firstName:'Chris',lastName:'Lee'}}};
  const call=async(s,n)=>({structuredContent:s==='fleet'?{slug:'cc',runs:[{summary:'A quiet run with nothing to act on.'}]}:
    n==='wiki_index'?{vault:'cc',pages:[{title:'Release notes',path:'release.md'}]}:
    {vault:'cc',path:'release.md',content:'---\nsources: '+('metadata '.repeat(300))+'\n---\nReview the header before launch.'}});
  const agency=agencyBriefs({financial,store:memory(),call,twGet:async path=>{
    assert.match(path,/includeCompletedTasks=false/);
    return {tasks,included};
  }});
  let attempts=0;
  const prep=clientPrep({agency:{...agency,clients:()=>[client],read:async()=>null},financial,
    documents:{read:async()=>[]},scopeNow:()=>null,ask:async(_,d)=>{
      attempts++;
      const [proof,launch,wiki]=d.evidence;
      assert.equal(d.evidence.length,3);
      assert.match(proof.text,/Artwork proof/);
      assert.match(launch.text,/Review & launch/);
      assert.doesNotMatch(launch.text,/Chris/);
      assert.equal(wiki.text,'Review the header before launch.');
      return {points:[{ref:proof.ref,quote:'Artwork proof',text:'Check what is holding up the artwork.'},
        {ref:launch.ref,quote:'Review & launch',text:'This is the clearest live blocker because it was due.'}],
        question:attempts===1?'Is the launch due tomorrow?':'Who can unblock the artwork?'};
    }});
  const job={origin:{requester:'U1'},args:{ids:[client.id]}};
  job.result=await prep.execute(job,{question:'Prep me for Creative Candles'},AbortSignal.timeout(3000));
  assert.equal(attempts,2);
  assert.match(job.result.text,/tasks\/10\|Review &amp; launch>  Chris Lee · new · due /);
  assert.ok(job.result.text.includes(today));
  assert.match(job.result.text,/tasks\/16\|Artwork proof>  No individual owner listed · blocked · no due date listed/);
  assert.match(job.result.text,/Who can unblock/);
  assert.doesNotMatch(job.result.text,/blocker|tomorrow|Restricted|salary|Hidden|Unsafe|quiet run|Fleet|metadata/);
  assert.ok(await prep.validate(job));
  tasks[0].assignees=[];assert.equal(await prep.validate(job),false);
  tasks[0].assignees=row.assignees;included.tasklists[4].isPrivate=true;
  assert.equal(await prep.validate(job),false);
});
test('meeting prep reserves space for transcript-backed decisions, risks and questions before long summaries',async()=>{
  const f=people();await enroll({...f,apply:true});
  f.store.data.set(keyFor('attendance','a'),{id:'a',verified:true,signedInOnly:true,accounts:[account],refreshAfter:Infinity});
  const item={source_index:0,quote:'Discuss launch.',text:'Confirm launch.'};
  const notes={summary:'background '.repeat(400),decisions:[item],risks:[item],todos:[item],
    open_questions:[{...item,text:'Unsupported',quote:'Missing'},{...item,text:'salary'},item]};
  const history=agencyHistory({...f,financial,db:{getState:async()=>({bot_id:'a',notes:{status:'ready',result:notes}}),
    getTranscript:async()=>({bot_id:'a',ended:'2026-12-01',transcript:[{text:'Discuss launch.'}]})}});
  const [page]=await history.pages([{id:'a'}],['U1'],undefined,1,{prep:true});
  for(const key of ['Decision','Question','Risk','Follow-up'])assert.ok(page.text.slice(0,1800).includes(key+': Confirm launch.'));
  assert.doesNotMatch(page.text,/Unsupported|salary/);
});
test('deleting the transcript after reading it blocks deferred delivery even with the same Zoom roster',async()=>{
  const f=people();await enroll({...f,apply:true});
  const row={id:'record',verified:true,signedInOnly:true,accounts:[account],refreshAfter:Infinity};
  f.store.data.set(keyFor('attendance','record'),row);
  let transcript={bot_id:'record',ended:'2026-12-01',transcript:[{text:'Discuss launch.'}]};
  const history=agencyHistory({...f,financial,db:{getState:async()=>null,getTranscript:async()=>transcript}});
  assert.equal(await history.allowed('record',['U1']),true);
  transcript=null;assert.equal(await history.allowed('record',['U1']),false);
  const health=await agencyBriefs({store:f.store}).health();
  assert.equal(health.covered,1);assert.equal(health.enrolled,1);
  assert.doesNotMatch(JSON.stringify(health),/U1|record/);
});
test('a timed out summary can supply only checked discussion excerpts and the requester’s verified task receipts',async()=>{
  const f=people();await enroll({...f,apply:true});
  f.store.data.set(keyFor('attendance','call'),{id:'call',verified:true,signedInOnly:true,accounts:[account],refreshAfter:Infinity});
  for(const [i,user,state,bot] of [[1,'U1','verified','call'],[2,'U2','verified','call'],[3,'U1','queued','call'],[4,'U1','verified','other']]){
    f.store.data.set(keyFor('spokendraft',i),{taskId:i,user,state,bot});
  }
  const transcript=[{text:'Review landing page.'},{text:'salary details'}];
  const item={source_index:0,quote:transcript[0].text,text:'Review landing page.'};
  const notes={status:'failed',cursor:2,total_segments:2,transcript_hash:require('../../src/surfaces/meeting/assistance-context').digest(transcript),
    result:{todos:[item,{...item,quote:'not there'},{...item,text:'salary'},{...item,source_index:1,quote:'salary details'}]}};
  const history=agencyHistory({...f,financial,db:{getState:async()=>({bot_id:'call',notes}),
    getTranscript:async()=>({bot_id:'call',ended:'2026-12-01',transcript})}});
  const read=async prep=>(await history.pages([{id:'call'}],['U1'],undefined,1,{prep}))[0];
  const page=await read(true);
  assert.deepEqual(page.receipts,['1']);
  assert.deepEqual(page.followUps,[{topic:item.text,quote:item.quote}]);
  assert.equal((await read(false)).followUps,undefined);
  assert.ok(await history.allowed('call',['U1'],undefined,page.revision));
  notes.cursor=1;assert.deepEqual((await read(true)).followUps,[]);
  notes.cursor=2;transcript.push({text:'Actually do not do that.'});
  assert.deepEqual((await read(true)).followUps,[]);
  assert.equal(await history.allowed('call',['U1'],undefined,page.revision),false);
});
test('meeting prep checks completion after the exact call end and withholds stale, private or reopened tasks',async t=>{
  const base=process.env.TEAMWORK_BASE_URL;
  process.env.TEAMWORK_BASE_URL='https://example.com';
  t.after(()=>{if(base===undefined)delete process.env.TEAMWORK_BASE_URL;else process.env.TEAMWORK_BASE_URL=base;});
  const end=Date.parse('2026-12-07T21:00:00Z');
  const task={name:'Winter creative proof',status:'completed',isPrivate:false,id:32,tasklistId:4,completedAt:'2026-12-08T01:00:00Z'};
  const project={...client,vaults:[],agents:[]};
  const agency=agencyBriefs({store:memory(),financial,now:()=>end+86400000,twGet:async path=>{
    assert.doesNotMatch(path,/proof|creative|private/i);
    const tasks=path.includes('completedAfter=')?[task,{...task,id:33,completedAt:new Date(end).toISOString()},
      {...task,id:34,isPrivate:true},{...task,id:35,completedAt:'2026-12-10T15:00:00Z'},
      {...task,id:36,name:'salary'},{...task,id:37,completedAt:null},{...task,id:38,status:'reopened'}]:[];
    return {tasks,included:{tasklists:{4:{isPrivate:false,projectId:'11'}}}};
  }});
  const signal=AbortSignal.timeout(3000);
  assert.deepEqual((await agency.prepTasks(project.projects[0],signal,end)).map(p=>p.task.id),['32']);
  const meeting={type:'meeting',title:'Creative Candles',text:'We discussed the winter campaign.',at:end,key:'call',
    url:'https://example.com/call',followUps:[{topic:'Prepare the proof',quote:'Please finish the Winter creative proof.'}]};
  const prep=clientPrep({agency:{...agency,clients:()=>[project],read:async()=>({meetings:[{id:'call'}]})},
    financial,scopeNow:()=>null,documents:{read:async()=>[]},history:{pages:async()=>[meeting],allowed:async()=>true},
    ask:async()=>({points:[{ref:1,text:'The team discussed winter creative.',quote:'winter campaign'}],question:'What feedback did the proof get?'})});
  const job={origin:{requester:'U1'},args:{ids:['cc']}};
  job.result=await prep.execute(job,{question:'Prep me for Creative Candles'},signal);
  assert.match(job.result.text,/Tasks from the call/);
  assert.match(job.result.text,/tasks\/32\|Winter creative proof.*marked complete 2026-12-07/);
  assert.ok(await prep.validate(job));
  task.isPrivate=true;assert.equal(await prep.validate(job),false);
  task.isPrivate=false;task.status='reopened';assert.equal(await prep.validate(job),false);
});
test('same-name work, generic chatter and fuzzy links never verify a commitment',()=>{
  const {followThrough,picked}=require('../../src/surfaces/slack/prep-follow-through');
  const row=(id,name)=>({task:{id,name}});
  const rows=[row('1','Winter creative proof'),row('2','Winter creative proof'),row('3','Late Season Sale Email'),
    row('4','Holiday Sale Meta Ad Creation'),row('5','Launch design checklist')];
  const item=(topic,quote=topic)=>({topic,quote});
  const {direct,options}=followThrough({followUps:[item('Winter creative proof'),item('PMax insights after this call','After this call I can check the email'),
    item('holiday sale creative'),item('Confirm task #5')],receipts:['5']},rows,()=>true);
  assert.deepEqual(direct,[rows[4]]);
  assert.deepEqual(options.map(o=>o.candidates.length),[1,0,0]);
  assert.deepEqual(picked(options,[{item:1,subject:'holiday sale creative',related:1}],()=>true)[0].page,rows[3]);
  assert.equal(picked(options,[{item:1,subject:'holiday sale creative',related:999}],()=>true)[0].page,null);
  assert.deepEqual(picked(options,[{item:1,subject:'invented subject',related:1}],()=>true),[]);
  assert.deepEqual(followThrough({followUps:[item('Check Teamwork task 2')]},rows,()=>true).direct,[rows[1]]);
});
test('a rejected summary preserves only checked related work, never a model claim of delivery',async()=>{
  const now=Date.now(),job={origin:{requester:'U1'},args:{ids:['cc']}};
  const meeting={type:'meeting',title:'Creative Candles',text:'We need winter sale artwork.',at:now-86400000,key:'m',
    url:'https://example.com/m',followUps:[{topic:'winter sale artwork',quote:'We need winter sale artwork.'}]};
  const row={type:'teamwork',title:'Website',key:'11',text:'Winter Sale banner',at:now,url:'https://example.com/app/tasks/56',
    task:{id:'56',name:'Winter Sale banner',status:'completed',completedAt:new Date(now-5000).toISOString()}};
  const agency={clients:()=>[client],read:async()=>({meetings:[{id:'m'}]}),prepareSources:async()=>({sections:[],missing:[]}),
    prepTasks:async()=>[row]};
  const service=clientPrep({agency,financial,scopeNow:()=>null,documents:{read:async()=>[]},
    history:{pages:async()=>[meeting],allowed:async()=>true},ask:async()=>({
      followUps:[{item:1,subject:'winter sale artwork',related:1}],question:'Is it ready?',
      points:[{ref:1,quote:'bogus source text',text:'You delivered everything.'}]})});
  const result=await service.execute(job,{question:'Prep me for Creative Candles'},AbortSignal.timeout(3000));
  assert.match(result.text,/Follow-ups from the call/);
  assert.match(result.text,/Winter sale artwork · Outcome unconfirmed/);
  assert.match(result.text,/tasks\/56.*marked complete/);
  assert.doesNotMatch(result.text,/delivered everything|Tasks from the call/);
  assert.ok(await service.validate({...job,result}));
});
test('a valid quote cannot turn unrelated current work into the main decision of the call',async()=>{
  const now=Date.now(),topic='Winter campaign creative';
  const meeting={type:'meeting',title:'Creative Candles',text:topic,at:now-86400000,key:'m',
    url:'https://example.com/m',followUps:[{topic,quote:'We discussed winter campaign creative.'}]};
  const task=(id,name)=>({type:'teamwork',title:'Creative Candles',text:name,at:now,url:'https://example.com/app/tasks/'+id,key:'11',
    task:{id,name,status:'new'}});
  const sections=[task('1','Build media deck'),task('2','Winter campaign activation'),task('3','Winter ad creation')];
  const service=clientPrep({agency:{clients:()=>[client],read:async()=>({meetings:[{id:'m'}]}),
    prepareSources:async()=>({sections,missing:[]}),prepTasks:async()=>[]},financial,scopeNow:()=>null,
    documents:{read:async()=>[]},history:{pages:async()=>[meeting]},ask:async(_,data)=>({
      followUps:[{item:1,subject:'Winter creative',excerpt:topic,related:data.followUps[0].candidates.find(c=>c.title==='Winter ad creation').number}],
      points:[{ref:4,quote:topic,text:'The media deck was the main item from the prior call.'},
        {ref:1,quote:'Build media deck',text:''}],question:'Which creative was used?'})});
  const result=await service.execute({origin:{requester:'U1'},args:{ids:['cc']}},{question:'Prep me for Creative Candles'},AbortSignal.timeout(3000));
  assert.match(result.text,/Follow-ups from the call.*\n.*Winter creative · Outcome unconfirmed/);
  assert.match(result.text,/Related task .*Winter ad creation/);
  assert.match(result.text,/Worth checking.*\n.*Build media deck/);
  assert.doesNotMatch(result.text,/main item|activation/);
});
test('a writer outage preserves related completed work using a phrase from both the transcript and the task',async()=>{
  const now=Date.now(),topic='Prepare the winter sale artwork';
  const meeting={type:'meeting',title:'Creative Candles',text:topic,at:now-86400000,key:'m',
    url:'https://example.com/m',followUps:[{topic,quote:'The winter sale is planned.'}]};
  const row={type:'teamwork',title:'Website',text:'Activate Winter Sale',at:now,key:'11',url:'https://example.com/app/tasks/99',
    task:{id:'99',name:'Activate Winter Sale',status:'completed',completedAt:new Date(now-5000).toISOString()}};
  const agency={clients:()=>[client],read:async()=>({meetings:[{id:'m'}]}),prepareSources:async()=>({sections:[],missing:[]}),
    prepTasks:async()=>[row]};
  const service=clientPrep({agency,financial,scopeNow:()=>null,documents:{read:async()=>[]},
    history:{pages:async()=>[meeting],allowed:async()=>true},ask:async()=>{throw Error('timeout');}});
  const result=await service.execute({origin:{requester:'U1'},args:{ids:['cc']}},{question:'Prep me for Creative Candles'},AbortSignal.timeout(3000));
  assert.match(result.text,/Winter sale · Outcome unconfirmed/);
  assert.match(result.text,/Related task .*tasks\/99.*marked complete/);
  assert.doesNotMatch(result.text,/artwork|Tasks from the call/);
  assert.deepEqual(require('../../src/surfaces/slack/prep-follow-through').sharedPhrases([{topic,quote:'Check the inbox',candidates:[row]}]),[]);
});
test('a page outage reports missing evidence without inventing a source',async()=>{
  const {agencyDocuments}=require('../../src/runtime/brain/agency-documents');
  const docs=agencyDocuments({store:{read:async()=>({updated:Date.now(),clients:{cc:['4']}})},knowledge:async()=>{throw Error('blocked');}});
  const scope={resources:['a'],catalog:{a:{type:'confluence',cloudId:'cloud'}}};
  let gaps=0;
  assert.deepEqual(await docs.read(client,scope,undefined,()=>gaps++),[]);
  assert.equal(gaps,1);
  assert.equal(request('What did we prepare for Creative Candles?'),null);
});
