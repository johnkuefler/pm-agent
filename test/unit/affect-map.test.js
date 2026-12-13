'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { affectPolicy, names, HOUR } = require('../../src/runtime/brain/affect/policy');
const { createAffectLayer } = require('../../src/runtime/brain/affect');
const { verifySlackRequest } = require('../../src/runtime/source-attestation');

function memory() {
  const rows = new Map();
  return { read: async key => structuredClone(rows.get(key)), async update(key, fn) {
    const value = fn(structuredClone(rows.get(key)));
    if (value) rows.set(key, structuredClone(value));
    return { value: value || rows.get(key), changed: Boolean(value) };
  } };
}
const start = 10 * 24 * HOUR;
const source = { resource: 'doc', documentId: 'record', title: 'Notes', url: 'https://example.org/notes', content: 'The release is on hold.' };
const args = { resource: 'doc', documentId: 'record' };
const shared = { revision: 'one', resources: ['doc'] };
const options = (level, disabled, extra = {}) => ({ expression: () => ({ level }), disabled, store: memory(), now: () => start, warn() {}, ...extra });

test('all thirteen signals follow each temperature and independent ablations retain the other twelve', () => {
  assert.equal(names.length,13);
  for (let level=0;level<=10;level++) for (const name of names) {
    const rules = affectPolicy(level,[name]);
    for (const other of names) assert.equal(rules.gain(other),other===name ? 0 : level/10);
  }
  for (const invalid of [-1,11,NaN,'8',2.5]) assert.equal(affectPolicy(invalid).gain('fear'),0);
});

test('desire ranks value at equal deadlines, curiosity funds a resolvable uncertainty and overdue work wins', () => {
  const item={next:start,cost:.5,value:.3,previous:{at:start,probability:.8}};
  const value={...item,value:.9};
  const uncertain={...item,previous:{at:start,probability:.5}};
  const compare=(off,a,b)=>affectPolicy(10,off).priority(a,start)-affectPolicy(10,off).priority(b,start);
  assert.ok(compare(['curiosity'],value,item)>0);
  assert.equal(compare(['desire','curiosity'],value,item),0);
  assert.ok(compare(['desire'],uncertain,item)>0);
  assert.equal(compare(['desire','curiosity'],uncertain,item),0);
  assert.ok(compare([], {...item,next:start-HOUR},value)>0);
  assert.equal(affectPolicy(0).priority(item,start),affectPolicy(0).priority(value,start));
});

test('surprise accelerates correction of a confident miss and sadness backs off only the failing approach', () => {
  const p=affectPolicy(10), plain=affectPolicy(10,['surprise']), noLoss=affectPolicy(10,['sadness']);
  const miss=p.observed({},.95,false,start);
  assert.ok(miss.probability < plain.observed({},.95,false,start).probability);
  assert.ok(p.retryMinutes(miss)<5);
  const repeated=p.observed(miss,.8,false,start+HOUR);
  assert.ok(p.retryMinutes(repeated)>noLoss.retryMinutes(repeated));
  assert.equal(p.observed({},.95,true,start).losses,0);
  assert.equal(p.observed(repeated,.6,true,start+2*HOUR).losses,0);
  assert.ok(p.forecast(miss,start+48*HOUR)>miss.probability);
});

test('pre-outcome calibration is bounded over a week and recovers when results reverse', () => {
  const policy=affectPolicy(10);
  let observation;
  for(let i=0;i<14*24;i++) {
    const at=start+i*HOUR, prediction=policy.forecast(observation,at), success=i>=5*24;
    observation=policy.observed(observation,prediction,success,at);
    assert.ok(observation.probability>=0 && observation.probability<=1);
  }
  assert.equal(observation.days.length,7);
  assert.equal(observation.days.reduce((n,d)=>n+d.runs,0),168);
  assert.ok(observation.days.every(d=>d.brier<d.baselineBrier));
  assert.equal(observation.losses,0);
});

test('stress uses sustained load, fatigue selects overdue consolidation and both recover', async () => {
  const p=affectPolicy(10), noStress=affectPolicy(10,['stress']), noFatigue=affectPolicy(10,['fatigue']);
  const late={due:48,capacity:16,at:start};
  assert.equal(p.workload({},late).concurrency,4);
  const old={load:2.5,at:start-HOUR,lastClear:start-3*HOUR};
  assert.equal(p.workload(old,late).concurrency,2);
  assert.equal(noStress.workload(old,late).concurrency,4);
  assert.equal(p.workload(old,late).consolidateFirst,true);
  assert.equal(noFatigue.workload(old,late).consolidateFirst,false);
  assert.equal(p.workload(old,{...late,due:0,at:start+5*24*HOUR}).concurrency,4);
  let clock=start;
  const layer=createAffectLayer(options(10,[],{now:()=>clock}));
  const due=Array.from({length:20},(_,i)=>({r:{projects:[],agents:[],vaults:[]},next:start,updated:start-i}));
  await layer.schedule(due,clock);
  clock+=2*HOUR;
  assert.equal((await layer.schedule(due,clock)).consolidateFirst,true);
  assert.equal(due[0].updated,start-19);
  await layer.consolidated(clock);
  assert.equal((await layer.schedule(due,clock+1)).consolidateFirst,false);
});

test('fear rechecks consequential evidence on Slack and voice without granting a source or trusting a changed record', async () => {
  for(const level of [0,4,10]) {
    let count=0,scope=shared;
    const turn=createAffectLayer(options(level,[])).turn('Can we ship?',()=>scope,async()=>({...source,content:String(count++)}));
    await turn.read(()=>scope,args);
    if(level) await assert.rejects(turn.verify([source]),/changed/);
    else await turn.verify([source]);
    assert.equal(count,level?2:1);
    scope={revision:'revoked',resources:[]};
    await assert.rejects(turn.read(()=>scope,args),/Access/);
  }
  assert.equal(affectPolicy(10).checkDepth({harm:.1,irreversibility:1,reach:1}),0);
  assert.ok(affectPolicy(10).checkDepth({harm:1,irreversibility:1,reach:1}) >
    affectPolicy(10).checkDepth({harm:1,irreversibility:.5,reach:.7}));
  const off=createAffectLayer(options(10,['fear'])).turn('Can we ship?',()=>shared,async()=>source);
  await off.read(()=>shared,args);
  await off.verify([source]);
});

test('frustration stops identical failed reads, permits different methods and calm ends repeated empty searches', async () => {
  for(const [disabled,expected] of [[[],2],[['frustration'],5]]) {
    let calls=0;
    const turn=createAffectLayer(options(10,disabled)).turn('What happened?',()=>shared,async(_scope,a)=>{
      if(a.search==='fresh')return [];
      calls++;throw Error('unavailable');
    });
    for(let i=0;i<5;i++)await assert.rejects(turn.read(()=>shared,args));
    assert.equal(calls,expected);
    assert.deepEqual(await turn.read(()=>shared,{resource:'doc',search:'fresh'}),[]);
  }
  for(const [disabled,expected] of [[[],1],[['calm'],4]]) {
    let calls=0;
    const turn=createAffectLayer(options(10,disabled)).turn('Question',()=>shared,async()=>{calls++;return [];});
    for(let i=0;i<4;i++)await turn.read(()=>shared,{resource:'doc',search:'one'});
    assert.equal(calls,expected);
    assert.equal(turn.cooldown(),!disabled.length);
    await turn.read(()=>shared,{resource:'doc',search:'two'});
    assert.equal(turn.cooldown(),false);
  }
});

test('disgust quarantines only independently rejected identities in the affected scope and expires', async () => {
  for (const disabled of [[],['disgust']]) {
    let clock=start, calls=0;
    const configuration=options(10,disabled,{now:()=>clock});
    const layer=createAffectLayer(configuration);
    const read=async()=>{if(++calls===1)throw Object.assign(Error('bad record'),{code:'NORA_SOURCE_IDENTITY_MISMATCH'});return source;};
    const lookup=scope=>layer.turn('query',()=>scope,read).read(()=>scope,args);
    await assert.rejects(lookup(shared),/bad record/);
    if(!disabled.length) {
      await assert.rejects(lookup(shared),/identity/);
      const restarted=createAffectLayer(configuration).turn('after restart',()=>shared,read);
      await assert.rejects(restarted.read(()=>shared,args),/identity/);
    }
    else await lookup(shared);
    assert.equal((await lookup({...shared,revision:'different'})).content,source.content);
    clock+=HOUR+1;
    assert.equal((await lookup(shared)).content,source.content);
  }
});

test('both application answer paths re-read risky citations at each active setting, and reject unsupported financial output at every setting', async () => {
  const { answerKnowledge } = require('../../src/runtime/knowledge-answer');
  for (const spoken of [false,true]) for (let level=0;level<=10;level++) {
    let reads=0, sensitive=false;
    const scope={...shared,catalog:{doc:{type:'confluence',pageId:'12',title:'Approval guide'}}};
    const run=()=>answerKnowledge({spoken,decision:{sources:['confluence']},question:'According to Confluence, can we ship?',scopeNow:()=>scope,
      affect:createAffectLayer(options(level,[])),financial:s=>s.includes('restricted detail'),
      lookup:async()=>{reads++;return {...source,source:'confluence'};},
      post:async()=>({data:{content:[{type:'text',text:JSON.stringify({kind:'fact',citations:[1],
        answer:sensitive?'restricted detail':'The release is on hold.'})}]}})});
    const result=await run();
    assert.equal(result.text,source.content);
    assert.equal(result.sources[0].resource,'doc');
    assert.equal(reads,level?2:1);
    sensitive=true;
    await assert.rejects(run(),/shareable/);
  }
});

test('request state never moves between meetings, and changed grants stop even cached results', async () => {
  const layer=createAffectLayer(options(10,[]));
  let count=0,current=shared;
  const read=async()=>{count++;return source;};
  const a=layer.turn('question',()=>current,read);
  const b=layer.turn('question',()=>shared,read);
  await a.read(()=>current,args);await a.read(()=>current,args);await b.read(()=>shared,args);
  assert.equal(count,2);
  current={revision:'revoked',resources:[]};
  await assert.rejects(a.read(()=>current,args),/Access/);
});

test('agency brief worker records forecasts before source reads, preserves its cap and isolates a failure to one client', async t => {
  const { agencyBriefs }=require('../../src/runtime/brain/agency-brief');
  const { keyFor }=require('../../src/runtime/collaboration-store');
  const { fingerprint }=require('../../src/runtime/brain/agency-summary');
  const old=process.env.TEAMWORK_BASE_URL;
  process.env.TEAMWORK_BASE_URL='https://test.example';
  t.after(()=>{if(old===undefined)delete process.env.TEAMWORK_BASE_URL;else process.env.TEAMWORK_BASE_URL=old;});
  let clock=start, running=false, calls=0;
  const store=memory(), affect=createAffectLayer(options(4,[],{store,now:()=>clock}));
  const clients=Array.from({length:17},(_,i)=>({id:'c'+i,name:'Client '+i,aliases:['Client '+i],
    projects:[{id:String(i+1),name:'Delivery'}],agents:[],vaults:[]}));
  const worker=agencyBriefs({store,affect,financial:()=>false,now:()=>clock,twGet:async path=>{
    if(running) {
      calls++;
      const id=Number(new URL(path,'https://test.example').searchParams.get('projectIds'))-1;
      const claim=await store.read(keyFor('agencybrief','c'+id));
      assert.equal(typeof claim.forecast,'number');
      if(id===0)throw Error('source unavailable');
    }
    return {tasks:[],included:{}};
  }});
  await store.update(keyFor('agencyregistry','clients'),()=>({format:2,updated:clock,historyAt:clock,clients,history:{}}));
  for(const client of clients) {
    const sections=await worker.currentSections([{type:'teamwork',key:client.projects[0].id}],client);
    await store.update(keyFor('agencybrief',client.id),()=>({hash:fingerprint(sections),summary:{text:'No shareable tasks in the current task list.',refs:[0]},next:clock-1}));
  }
  running=true;
  await worker.tick();
  assert.equal(calls,16);
  await worker.tick();
  assert.equal(calls,17);
  const missed=await store.read(keyFor('agencybrief','c0')), healthy=await store.read(keyFor('agencybrief','c1'));
  assert.equal(missed.failures,1);
  assert.equal(missed.observation.days[0].successes,0);
  assert.equal(healthy.observation.days[0].successes,1);
  assert.ok(missed.next < healthy.next);
});

function signed(origin,text,thread,ts) {
  const body={team_id:origin.team,event_id:'review'+ts,event:{type:'message',channel_type:'im',channel:origin.channel,user:origin.user,text,ts,thread_ts:thread}};
  const rawBody=Buffer.from(JSON.stringify(body)), timestamp=String(Math.floor(Date.now()/1000));
  const signature='v0='+crypto.createHmac('sha256','fixture').update('v0:'+timestamp+':').update(rawBody).digest('hex');
  return [body,verifySlackRequest({body,rawBody,timestamp,signature,signingSecret:'fixture'}).attestation];
}
test('guilt requires attributable harm and confirmed repair; trust is personal and correctable; pleasure closes optional checking',async()=>{
  const origin={team:'T',user:'U',channel:'D123',direct:true};
  for(const disabled of [[],['trust'],['guilt'],['pleasure'],['all']]) {
    const layer=createAffectLayer(options(10,disabled)), review=layer.reviews;
    let checks=0,seq=0;
    const replies=[];
    const actions={allowed:async()=>true,post:async(o,text)=>replies.push(text),serialize:(_key,work)=>work(),recheck:async()=>{checks++;return true;}};
    const event=(text,thread,who=origin)=>review.handle(...signed(who,text,thread,String(++seq)),actions);
    await review.remember(origin,{ok:true,ts:'receipt'},'Question','knowledge','one');
    assert.equal(await event('your answer caused rework','receipt',{...origin,user:'other'}),false);
    assert.equal(await event('your answer caused rework','unrelated'),false);
    assert.equal(await event('your answer caused rework',undefined),false);
    const harm=signed(origin,'your answer caused rework','receipt',String(++seq));
    const otherBody=signed({...origin,user:'other'},'your answer caused rework','receipt','999')[0];
    assert.equal(await review.handle(otherBody,harm[1],actions),false);
    await review.handle(...harm,actions);
    await review.handle(...harm,actions);
    await review.remember(origin,{ok:true,ts:'receipt'},'Question','knowledge','one');
    const noGuilt=disabled.includes('guilt')||disabled.includes('all');
    assert.equal(checks,noGuilt?0:1);
    const noTrust=disabled.includes('trust')||disabled.includes('all');
    assert.equal((await review.extraChecks(origin))>0,!noTrust);
    assert.equal(await review.extraChecks({...origin,user:'other'}),0);
    await event('that answer helped','receipt');
    assert.match(replies.at(-1),/repair open/);
    if(noGuilt) await event('recheck this answer','receipt');
    await event('that fixed it','receipt');
    assert.match(replies.at(-1),/repair confirmed/);
    assert.equal((await review.extraChecks({...origin,thread:'receipt'},'Question'))>0,disabled.includes('pleasure'));
    assert.equal((await review.extraChecks({...origin,thread:'receipt'},'Different question'))>0,!noTrust);
    await event('show my answer feedback');
    assert.match(replies.at(-1),/0 reported issues still open/);
    await event('reset my answer feedback');
    assert.equal(await review.extraChecks(origin),0);
  }
});
