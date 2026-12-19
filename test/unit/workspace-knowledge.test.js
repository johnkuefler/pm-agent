'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createCollaboration}=require('../../src/runtime/collaboration');
const {workspaceKnowledge,clientKnowledge}=require('../../src/runtime/access-context');
const {agencyDelivery,briefIntent}=require('../../src/runtime/brain/agency-delivery');
const {rememberScreen,liveDiscussion}=require('../../src/surfaces/meeting/live-discussion');
const {keyFor}=require('../../src/runtime/collaboration-store');
const cfg={workspace:'T',version:1,actors:{},resources:{
  guide:{type:'confluence'},wiki:{type:'wiki'},old:{type:'teamwork',revoked:true}
}};

test('workspace answers are independent of Zoom roster, Slack destination and prior attendance',async()=>{
  assert.equal(workspaceKnowledge(cfg,'foreign','C'),null);
  for(const destination of ['zoom:call','D','G','C']){
    const scope=workspaceKnowledge(cfg,'T',destination);
    assert.deepEqual(scope.actions,[]);
    assert.deepEqual(scope.resources,['guide','wiki']);
    const audience=()=>({scope,users:[],channel:destination==='C'||destination==='G'});
    const docs=[{type:'meeting',key:'call',text:'We chose the park.',title:'Planning',url:'https://example.com/notes'}];
    const service=agencyDelivery({
      briefs:{meetingList:async()=>[{id:'call'}]},
      history:{pages:async(m,u,s,l,o)=>o.workspace?docs:[],allowed:async(k,u,s,r,shared)=>shared},
      synthesize:async()=>({text:docs[0].text,refs:[0]})
    });
    const result=await service.respond('Where are we meeting?',{id:'meetings'},audience,undefined,null,
      {route:'history',spoken:destination.startsWith('zoom')});
    assert.equal(result.text,docs[0].text);
    assert.equal(result.sources[0].documentId,'call');
  }
});

for(const change of ['none','punctuation','record','excerpt','question','cancel','withdraw','failure'])
  test('spoken draft reopens the cited meeting before reuse: '+change,async()=>{
    const page={type:'meeting',key:'one',revision:'a',title:'Review',text:'original',
      url:'https://'+process.env.RAILWAY_PUBLIC_DOMAIN+'/transcripts/one'};
    let reads=0,answers=0,checks=0;
    const service=agencyDelivery({briefs:{meetingList:async()=>[{id:'one'}]},
      history:{pages:async()=>{reads++;return [{...page}];},
        allowed:async()=>++checks===1 || change!=='withdraw'},
      synthesize:async()=>{
        answers++;
        if(answers===2 && change==='failure')throw Error('offline');
        return {text:'Answer '+answers,refs:[0]};
      }});
    const audience=()=>({scope:workspaceKnowledge(cfg,'T','zoom:one'),users:[]});
    const prior={route:'history',question:'What was on screen?',urls:[page.url]};
    const client={id:'meetings',name:'My meetings'};
    const first=await service.respond(prior.question,client,audience,undefined,null,{route:'history',spoken:true});
    const controller=new AbortController();
    const historyDraft=first.prepareHistory(change==='punctuation'?'Why':'Why?',controller.signal);
    await historyDraft.result;
    assert.equal(reads,1);
    assert.equal(checks,1);
    if(change==='record')page.revision='b';
    if(change==='excerpt')page.text='other evidence';
    if(change==='cancel')controller.abort();
    const result=await service.respond(change==='question'?'When?':'Why?',client,audience,undefined,prior,
      {route:'history',spoken:true,continuing:true,historyDraft});
    assert.equal(reads,2);
    assert.equal(checks,2);
    if(change==='withdraw')return assert.deepEqual(result.sources,[]);
    const reused=change==='none'||change==='punctuation';
    assert.equal(result.text,reused?'Answer 2':'Answer 3');
    assert.equal(Boolean(result.timing.prepared),reused);
  });

test('a follow-up remains grounded in the cited meeting even when another call ranks higher',async()=>{
  const calls=['second','first'].map(key=>({type:'meeting',key,title:'Review',url:'https://'+process.env.RAILWAY_PUBLIC_DOMAIN+'/transcripts/'+key,text:key}));
  const prior={route:'history',question:'What did we see?',urls:[calls[1].url]};
  const intent=briefIntent({route:'history',focus:'current',detail:'verify'},prior);
  assert.equal(intent.continuing,true);
  assert.equal(briefIntent({route:'history',detail:'another'},prior).continuing,false);
  assert.equal(briefIntent({route:'history',callDate:'latest'},prior).continuing,false);
  const service=agencyDelivery({briefs:{meetingList:async()=>calls.map(c=>({id:c.key}))},
    history:{pages:async rows=>{assert.deepEqual(rows,[{id:'first'}]);return calls;},allowed:async()=>true},
    synthesize:async(_,pages,gate,signal,q)=>{
      assert.deepEqual(pages.map(p=>p.key),['first']);
      assert.equal(pages[0].previouslyCited,true);
      assert.deepEqual(q,{latestQuestion:'What did we decide?',previousQuestion:prior.question});
      return {text:pages[0].text,refs:[0]};
    }});
  const result=await service.respond('What did we decide?',{id:'meetings'},
    ()=>({scope:workspaceKnowledge(cfg,'T','zoom:one'),users:[]}),undefined,prior,intent);
  assert.equal(result.text,'first');
  assert.equal(result.sources[0].url,prior.urls[0]);
});

test('the live composition grants reads to calendar and requested Zoom sessions without changing mute or writes',async t=>{
  const saved={...process.env};
  t.after(()=>{process.env=saved;});
  process.env={NORA_SLACK_KNOWLEDGE_POLICY:JSON.stringify(cfg),NORA_ZOOM_ENABLED:'1',
    NORA_AGENCY_BRIEFS:'1',NORA_MEETING_DM_ACTORS:'T:U',NORA_KNOWLEDGE_ENABLED:'1',
    NORA_VOICE_LOOKUPS_ENABLED:'1',DATABASE_URL:'fixture'};
  const key=keyFor('meeting','one');
  const record={bot:'one',expires:Date.now()+60000,room:{id:'r'},muted:false,
    origin:{team:'T',user:'U',channel:'D1',meetingOnly:true,direct:true}};
  const c=createCollaboration({app:new Proxy({},{get:()=>()=>{}}),db:{getState:async k=>k===key?record:null},
    directory:'.',financial:()=>false,taskIntake:{}});
  assert.equal(await c.voice('one',{bot_id:'foreign'}),null);
  const roster=new Map();
  for(const requested of [true,false]){
    const voice=await c.voice('one',{bot_id:'one',...(requested?{meetingKey:key}:{})},()=>roster);
    assert.equal(voice.canLookup(),true);
    assert.equal(voice.muted,requested?false:undefined);
    const before=voice.scopeNow();
    roster.set(String(roster.size),{present:true});
    assert.deepEqual(voice.scopeNow(),before);
    assert.deepEqual(before.resources,['guide','wiki']);
    assert.deepEqual(before.actions,[]);
  }
  assert.equal(c.scope({team:'T',user:'other',channel:'D2',direct:true}),null);
  assert.deepEqual(c.group.scope({team:'T',user:'other',channel:'G'}).resources,['guide','wiki']);
  record.state='ended';
  await assert.rejects(c.voice('one',{bot_id:'one',meetingKey:key}));
});

test('a client outside the original catalog gets its indexed vault and Fleet records without write grants',()=>{
  const scope=workspaceKnowledge(cfg,'T','zoom:one');
  const client={name:'Lakeside',projects:[],vaults:['lake'],agents:[{slug:'design'}]};
  const expanded=clientKnowledge(scope,client);
  assert.equal(expanded.resources.length,4);
  assert.equal(expanded.catalog[expanded.resources[2]].vault,'lake');
  assert.equal(expanded.catalog[expanded.resources[3]].agentSlug,'design');
  assert.deepEqual(expanded.actions,[]);
  assert.equal(scope.resources.length,2);
  assert.notEqual(expanded.revision,scope.revision);
  assert.equal(clientKnowledge(scope,client).revision,expanded.revision);
});

test('current call retains bounded screen facts after sharing stops, without mixing meetings',()=>{
  const session={};
  for(let i=0;i<6;i++)rememberScreen(session,i,'Page '+i);
  rememberScreen(session,4,'Late text');
  rememberScreen(session,6,'Protected');
  const excerpts=liveDiscussion(session,s=>s==='Protected');
  assert.match(excerpts,/Page 5/);
  assert.doesNotMatch(excerpts,/Page 0|Late text|Protected/);
  assert.equal(liveDiscussion({},()=>false),'');
  const row={recording_id:'a',source:'recall',start_seconds:5,speaker:'Sam',text:'Bring a red umbrella.'};
  session.transcript=[row,{...row,recording_id:'b',text:'Different meeting'}];
  session.discussionAudience={recording:'a',since:18};
  const current=liveDiscussion(session,()=>false,undefined,true);
  assert.match(current,/red umbrella/);
  assert.doesNotMatch(current,/Different meeting/);
});
