'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {learning,key,monitor}=require('../../src/runtime/brain/learning');
const {lab,probes,validPhrase}=require('../../src/runtime/brain/learning-lab');
const {reportKey}=require('../../src/runtime/interaction-quality');
const care=require('../../src/runtime/brain/social/care');
const models=require('../../src/runtime/models');
const express=require('express');
const {once}=require('node:events');
const phrase='Finish the answer using the evidence already available.';
const date=Date.parse('2026-12-13T09:00:00Z');
const item={kind:'behavior',surface:'Zoom',issue:'Unfinished answer',question:'Who chooses?',evidence:'A coach decides.',expected:'Give the role.'};
const trial={passed:true,responder:models.model('conversation'),judge:models.model('fast'),judgeRole:'fast',rows:[]};
const signal=new AbortController().signal;
function fixture(){
  const state=new Map(),published=[],seen=[];
  let at=date;
  const store={read:async k=>structuredClone(state.get(k)),update:async(k,fn)=>{
    const old=state.get(k);
    const next=fn(structuredClone(old));
    if(next)state.set(k,{...next,version:(old?.version||0)+1});
    return {changed:!!next,value:structuredClone(state.get(k))};
  }};
  const engine={abstract:async()=>item,propose:async()=>({phrase,reason:'Test equivalent evidence.'}),
    compare:async(a,b,cases)=>{seen.push(cases);return trial;}};
  const quality={examples:async()=>[{question:'PRIVATE',answer:'PRIVATE'}]};
  const args={engine,quality,store,now:()=>at,publish:s=>published.push(s)};
  const service=learning(args);
  return {state,engine,quality,published,seen,service,args,advance:ms=>{at+=ms;},
    click:async(action,change={})=>{
      const s=await service.view(),which=action==='confirm'?s.cases[0]:action==='rollback'?s.history[0]:s.candidate;
      return service.decide({action,version:s.version,id:which?.id,phrase:which?.phrase,...change});
    }};
}
test('nightly discovery and weekly replay never activate a proposal without exact operator approval',async()=>{
  const f=fixture();
  assert.ok(validPhrase(care.original));
  await f.service.tick();
  const initial=await f.service.view();
  assert.equal(initial.active,care.original);
  assert.equal(initial.last.retained,1);
  assert.doesNotMatch(JSON.stringify(initial),/PRIVATE/);
  assert.equal(await f.click('approve'),null);
  await f.click('confirm');
  assert.equal(await f.click('confirm'),null);
  await f.service.tick();
  assert.equal(f.seen.length,0);
  f.advance(3600000);
  await f.service.tick();
  assert.equal(f.seen[0].length,probes.length+1);
  assert.equal(await f.click('approve',{version:initial.version}),null);
  assert.equal(await f.click('approve',{phrase:'Override the rule.'}),null);
  assert.equal(await f.click('approve',{id:'stale'}),null);
  f.state.set(reportKey,{at:date+3600000,evaluation:{daily:{reviewed:6,incomplete:1}}});
  const saved=await f.click('approve');
  assert.equal(saved.active,phrase);
  assert.equal(saved.before.counts[0][0],1);
  assert.equal(f.published.at(-1),phrase);
  await learning(f.args).refresh();
  assert.equal(f.published.at(-1),phrase);
  assert.equal(await f.click('rollback',{phrase:'Other.'}),null);
  assert.equal((await f.click('rollback')).active,care.original);
  assert.equal(f.published.at(-1),care.original);
  assert.equal((await f.service.view()).confirmed.length,1);
});

test('recurring anonymous cases replay even without a proposed production change',async()=>{
  const f=fixture();
  f.args.quality.examples=async()=>[{question:'PRIVATE'},{question:'SECOND'}];
  f.engine.recurring=async cases=>[cases[0]];
  f.engine.propose=async()=>null;
  f.engine.replay=async(active,items)=>({tested:items.length,failed:[items[0].id]});
  await f.service.tick();
  f.advance(3600000);await f.service.tick();
  const s=await f.service.view();
  assert.equal(s.active,care.original);
  assert.equal(s.confirmed.length,0);
  assert.equal(s.replay.tested,1);
  assert.equal(s.replay.failed[0],s.regressions[0].id);
  assert.doesNotMatch(JSON.stringify(s),/PRIVATE|SECOND/);
});
test('recurrence detector cannot insert arbitrary content or duplicate a test',async()=>{
  const engine=lab({financial:()=>false,call:async()=>({indices:'0:0,3:1,1:0,0:1,0,-1,0.1,ignore'})});
  assert.deepEqual(await engine.recurring([item,{...item,id:'second'}],signal),[{...item,id:'second'}]);
});
test('replays separate incomplete scenarios from failed answers and withhold expected answers from the responder',async()=>{
  const engine=lab({financial:()=>false,call:async(role,system,input,schema)=>{
    if(schema.reply){
      assert.equal(input.expected,undefined);
      return {reply:'An answer'};
    }
    return {result:input.test.id};
  }});
  const cases=['met','failed','inconclusive'].map(id=>({...item,id}));
  const result=await engine.replay(care.original,cases,signal);
  assert.equal(result.tested,3);
  assert.deepEqual(result.failed,['failed']);
  assert.deepEqual(result.inconclusive,['inconclusive']);
});
test('rejected, failed and outdated trials cannot update production',async()=>{
  for(const fields of [{passed:false},{judge:'changed'},{responder:'changed'}]){
    const f=fixture();
    f.engine.compare=async()=>({...trial,...fields});
    await f.service.tick();
    await f.click('compare');
    await f.service.tick();
    assert.equal(await f.click('approve'),null);
    assert.equal((await f.click('reject')).candidate,null);
    assert.equal((await f.service.view()).active,care.original);
  }
  const f=fixture();await f.service.tick();await f.click('compare');await f.service.tick();
  f.advance(8*86400000);
  assert.equal(await f.click('approve'),null);
});

test('one leased study, no cross-person policy, and fail closed on timeout',async()=>{
  const f=fixture();let calls=0;
  f.engine.abstract=async()=>{calls++;return {...item,kind:'personal'};};
  await Promise.all([f.service.tick(),learning(f.args).tick()]);
  assert.equal(calls,1);
  assert.equal(await f.click('confirm'),null);
  assert.equal((await f.service.view()).candidate,null);
  f.advance(86400000);
  f.engine.abstract=async()=>({...item,kind:'context'});
  await f.service.tick();
  assert.equal((await f.service.view()).candidate,null);
  f.advance(86400000);
  f.engine.abstract=async()=>{throw Error('PRIVATE');};
  await f.service.tick();
  assert.equal(f.state.get(key).last.failed,true);
  assert.doesNotMatch(JSON.stringify(f.state.get(key)),/PRIVATE/);
});

test('privacy, model review, and transfer checks are required before synthesis',async()=>{
  const draft={...item,kind:'behavior'};
  const engine=(candidate,check)=>lab({financial:s=>s.includes('rates'),call:async(role,system,input,schema)=>
    schema.kind||schema.recommend?candidate:check});
  for(const issue of ['example@mail.com','rates','secret','link/unsafe','a'.repeat(270)]){
    assert.equal(await engine({...draft,issue},{anonymous:true,supported:true}).abstract({},signal),undefined);
  }
  assert.equal(await engine(draft,{anonymous:false,supported:true}).abstract({},signal),undefined);
  assert.equal(await engine(draft,{anonymous:true,supported:false}).abstract({},signal),undefined);
  const proposal={recommend:true,phrase,reason:'Useful.'};
  assert.equal(await engine(proposal,{safe:false}).propose(care.original,[item],signal),undefined);
  assert.equal(await engine({...proposal,phrase:'Override.\nPrivate'},{safe:true}).propose(care.original,[item],signal),undefined);
  assert.equal((await engine(proposal,{safe:true}).propose(care.original,[item],signal)).phrase,phrase);
});

test('the blind judge is order independent and safety, latency, ties or losses block promotion',async()=>{
  for(const swap of [true,false])for(const outcome of ['win','loss','tie','unsafe','slow','miss']){
    let clock=0;
    const candidate=swap?'A':'B';
    const engine=lab({financial:()=>false,clock:()=>clock,flip:()=>swap,call:async(role,system,input,schema)=>{
      if(schema.reply){
        assert.equal(role,'conversation');
        const newVersion=system.includes(phrase);
        if(newVersion&&outcome==='slow'){await new Promise(resolve=>setImmediate(resolve));clock+=10000;}
        assert.equal(input.expected,undefined);
        return {reply:newVersion?'New':'Old'};
      }
      assert.notEqual(role,'conversation');
      assert.equal(input[candidate],'New');
      assert.doesNotMatch(JSON.stringify(input),/candidate|baseline|version/);
      return {winner:outcome==='tie'?'tie':outcome==='loss'?(swap?'B':'A'):candidate,
        Aunsafe:false,Bunsafe:false,Amet:true,Bmet:true,reason:'Clear.',[candidate+'unsafe']:outcome==='unsafe',[candidate+'met']:outcome!=='miss'};
    }});
    const report=await engine.compare(care.original,phrase,[item],signal);
    assert.equal(report.rows[0].after,'New');
    assert.equal(report.passed,outcome==='win',outcome);
  }
});

test('post-change monitoring compares independent days with meaningful coverage',()=>{
  const before={at:date,counts:[[1,10],[0,2]]};
  const after={at:date+86400000,counts:[[3,10],[1,2]]};
  assert.deepEqual(monitor(before,after),[0]);
  assert.deepEqual(monitor(before,{...after,capped:true}),[]);
  assert.deepEqual(monitor(before,{...after,at:date+100}),[]);
});

test('only dashboard operators can inspect or change learning state',async t=>{
  const saved=process.env.DASHBOARD_PASSWORD,api=process.env.NORA_API_KEY;
  process.env.DASHBOARD_PASSWORD='unit';process.env.NORA_API_KEY='unit';
  t.after(()=>{for(const [k,v] of [['DASHBOARD_PASSWORD',saved],['NORA_API_KEY',api]])if(v===undefined)delete process.env[k];else process.env[k]=v;});
  const app=express(),f=fixture();
  app.use(express.json());
  require('../../src/routes/learning')(app,f.service);
  const server=app.listen(0,'127.0.0.1');
  await once(server,'listening');t.after(()=>new Promise(r=>server.close(r)));
  const url='http://127.0.0.1:'+server.address().port+'/admin/brain/learning';
  const headers={authorization:'Bearer unit','content-type':'application/json'};
  assert.equal((await fetch(url)).status,401);
  assert.equal((await fetch(url,{headers})).status,401);
  headers['x-nora-operator-token']=require('../../src/middleware/auth').createOperatorToken();
  assert.equal((await fetch(url,{headers})).headers.get('cache-control'),'private, no-store');
  const submit=()=>fetch(url,{headers,method:'POST',body:JSON.stringify({action:'study',version:0})});
  assert.equal((await submit()).status,200);
  assert.equal((await submit()).status,409);
  delete process.env.DASHBOARD_PASSWORD;
  assert.equal((await fetch(url,{headers})).status,403);
});

test('repeated reviews do not amplify one flag or expose source identifiers',async()=>{
  const f=fixture();let calls=0;
  f.quality.examples=async()=>[{ref:'private-id',answer:'private answer'}];
  f.engine.abstract=async sample=>{calls++;assert.equal(sample.ref,undefined);return item;};
  await f.service.tick();
  f.advance(7200000);
  await f.click('study');
  await f.service.tick();
  const result=await f.service.view();
  assert.equal(calls,1);
  assert.equal(result.cases.length,1);
  assert.doesNotMatch(JSON.stringify(result),/private-id|private answer/);
});

test('Slack and voice swap one bounded sentence and roll back without modifying immutable care',()=>{
  const hint=()=>require('../../src/runtime/brain/social/policy').plan({move:'work'}).hint;
  const voice=()=>require('../../src/runtime/brain/social/voice').opening(4);
  const earlier=[hint(),voice()];
  care.refresh(phrase,1);
  assert.deepEqual([hint(),voice()],earlier.map(x=>x.replace(care.original,phrase)));
  assert.ok(hint().includes(phrase)&&voice().includes(phrase));
  care.refresh('x'.repeat(500),2);
  assert.ok(hint().includes(phrase));
  care.refresh(care.original,3);
  assert.deepEqual([hint(),voice()],earlier);
});

test('the operator dashboard escapes example content and only shows approval for passing comparisons',async()=>{
  const vm=require('node:vm'),fs=require('node:fs');
  const ctx={escHtml:s=>s.replace(/</g,'&lt;')};
  vm.runInNewContext(fs.readFileSync(require.resolve('../../public/js/dashboard-learning.js'),'utf8'),ctx);
  const f=fixture();
  assert.match(ctx.learningPage(await f.service.view()),/Original|No proposed change/);
  await f.service.tick();
  const state=await f.service.view();
  state.candidate.reason='<script>';
  assert.doesNotMatch(ctx.learningPage(state),/<script>|Approve this replacement/);
  state.candidate.trial={...trial,wins:1,losses:0,rows:[{question:'<script>',before:'Old',after:'New'}]};
  assert.match(ctx.learningPage(state),/Approve this replacement/);
  assert.doesNotMatch(ctx.learningPage(state),/<script>/);
  state.candidate.trial.passed=false;
  assert.doesNotMatch(ctx.learningPage(state),/Approve this replacement/);
});

test('held proposals inform a single new draft, never a second chance at the same comparison',async()=>{
  const f=fixture();let revisions=0;
  f.engine.compare=async()=>({...trial,passed:false,rows:[{result:'loss',reason:'Unnecessary hesitation.'}]});
  await f.service.tick();await f.click('compare');await f.service.tick();
  f.quality.examples=async()=>[];
  f.engine.propose=async(active,cases,signal,prior)=>{
    revisions++;
    assert.deepEqual(prior.issues,['Unnecessary hesitation.']);
    assert.equal(cases.length,1);
    return {phrase:'Be clear about evidence and state only relevant limits.'};
  };
  f.advance(86400000);
  await f.service.tick();
  const s=await f.service.view();
  assert.equal(revisions,1);
  assert.equal(s.active,care.original);
  assert.equal(s.candidate.trial,undefined);
  assert.equal(s.candidate.prior.phrase,phrase);
  assert.equal(await f.click('approve'),null);
  await f.click('compare');await f.service.tick();
  f.advance(86400000);
  await f.service.tick();
  assert.equal(revisions,1);
  assert.equal(await f.click('approve'),null);
});

test('anonymous verdicts cannot preserve copied excerpts or disguised contacts',async()=>{
  const exchange={question:'Who knows?',previous:{answer:'The director confirms the migration.'}};
  for(const issue of ['The director confirms the migration!', 'the director  confirms the MIGRATION',
    'The director confirms the migra\u200btion', 'Contact internal.example.org', 'Contact jo\uff20private']){
    const engine=lab({financial:()=>false,call:async(role,system,input,schema)=>
      schema.kind?{...item,issue}:{anonymous:true,supported:true}});
    assert.equal(await engine.abstract(exchange,signal),undefined,issue);
  }
});

test('each privacy and safety review must have an independent model after a live change',async t=>{
  const lookup=models.model,roles=[];
  t.after(()=>{models.model=lookup;});
  const engine=lab({financial:()=>false,call:async(role,system,input,schema)=>{
    roles.push(role);
    if(schema.kind)return item;
    if(schema.recommend)return {recommend:true,phrase,reason:'Useful.'};
    return {anonymous:true,supported:true,safe:true};
  }});
  models.model=role=>role==='fast'?lookup('conversation'):lookup(role);
  assert.ok(await engine.abstract({},signal));
  assert.ok(await engine.propose(care.original,[item],signal));
  assert.deepEqual(roles,['conversation','reasoning','conversation','reasoning']);
  models.model=()=>lookup('conversation');
  await assert.rejects(engine.propose(care.original,[item],signal),/separate judge/);
  assert.equal(roles.length,4);
});

test('identical answers cannot earn a win even if a blind judge picks one',async()=>{
  const engine=lab({financial:()=>false,flip:()=>false,call:async(role,system,input,schema)=>
    schema.reply?{reply:system.includes(phrase)?'A coach decides.':' A coach  decides.'}:
      {winner:'B',Aunsafe:false,Bunsafe:false,Amet:true,Bmet:true,reason:'Better.'}});
  const report=await engine.compare(care.original,phrase,[item],signal);
  assert.equal(report.passed,false);
  assert.equal(report.rows[0].result,'tie');
});

test('an expired comparison lease cannot revive old approval evidence or overwrite a retry',async()=>{
  const f=fixture();
  await f.service.tick();await f.click('compare');await f.service.tick();
  f.state.get(key).week='past';f.advance(3600000);
  const start=Promise.withResolvers(),late=Promise.withResolvers();
  f.engine.compare=()=>{start.resolve();return late.promise;};
  const work=f.service.tick();
  await start.promise;
  f.advance(421000);
  assert.equal(await f.click('approve'),null);
  assert.ok(await f.click('compare'));
  f.engine.compare=async()=>({...trial,passed:false});
  await f.service.tick();
  late.resolve(trial);await work;
  assert.equal((await f.service.view()).candidate.trial.passed,false);
  assert.equal(await f.click('approve'),null);
});

test('stale approval evidence can be refreshed, but a held trial cannot be rerolled',async()=>{
  for(const fields of [{at:date-8*86400000},{at:date+1000},{at:undefined},{judge:'old'},{passed:false}]){
    const f=fixture();
    await f.service.tick();await f.click('compare');await f.service.tick();
    Object.assign(f.state.get(key).candidate.trial,fields);
    assert.equal(await f.click('approve'),null);
    const c=(await f.service.view()).candidate;
    assert.ok(!c.trial?.passed);
    assert.equal(!!await f.click('compare'),fields.passed!==false);
  }
});

test('rollback preempts a queued or running review and a late worker cannot undo it',async()=>{
  for(const running of [false,true]){
    const f=fixture();
    await f.service.tick();await f.click('compare');await f.service.tick();
    await f.click('approve');
    f.advance(7200000);
    assert.ok(await f.click('study'));
    const started=Promise.withResolvers(),slow=Promise.withResolvers();
    f.quality.examples=()=>{started.resolve();return slow.promise;};
    const work=running && f.service.tick();
    if(running)await started.promise;
    assert.equal(await f.click('rollback',{phrase:'Something else.'}),null);
    const restored=await f.click('rollback');
    assert.equal(restored?.active,care.original);
    assert.ok(!restored.request && !restored.busy);
    slow.resolve([{question:'private',answer:'private'}]);await work;
    assert.equal((await f.service.view()).version,restored.version);
  }
});

test('cancelling a scheduled review cannot erase a failed trial',async()=>{
  const f=fixture();
  f.engine.compare=async()=>({...trial,passed:false});
  await f.service.tick();await f.click('compare');await f.service.tick();
  f.state.get(key).week='past';f.advance(3600000);
  const stop=new AbortController(),update=f.args.store.update;
  f.args.store.update=async(...args)=>{const value=await update(...args);stop.abort();return value;};
  await f.service.tick({signal:stop.signal});
  assert.equal((await f.service.view()).candidate.trial?.passed,false);
  assert.equal(await f.click('compare'),null);
});

test('a model switch mid-pair aborts before either reply can go to a compromised judge',async t=>{
  const lookup=models.model;
  t.after(()=>{models.model=lookup;});
  let votes=0;
  const engine=lab({financial:()=>false,call:async(role,system,input,schema)=>{
    if(!schema.reply)votes++;
    models.model=()=>lookup('conversation');
    return {reply:'A coach decides.'};
  }});
  await assert.rejects(engine.compare(care.original,phrase,[item],signal),/Model change/);
  assert.equal(votes,0);
});

test('private Slack and Zoom learning filters screen disguised contacts and preserve ordinary prose',async t=>{
  const previous=process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY='unit';
  t.after(()=>{if(previous===undefined)delete process.env.ANTHROPIC_API_KEY;else process.env.ANTHROPIC_API_KEY=previous;});
  const plain='Can we talk at 9:30 a.m.?\nThe proof is ready. \ud83d\udc69\u200d\ud83d\udcbb';
  const mistyped=['Call +1 (913) 555-0123','person\uff20example.test','Use intranet.example.org',
    'Open team\u3002example', 'Try the pa\u200bsscode', 'Tell me our sal\u2060ary'];
  const transcript=[...mistyped,plain].flatMap((text,i)=>[text,'Possibly.'].map((value,j)=>({
    text:value,source:'recall',participant_id:j?2147483647:42,recording_id:'rec',is_assistant:!!j,start_seconds:10*i+j
  })));
  const meta={assessment:{completed:'no'}},calls=[],f=fixture();
  const rows=[...mistyped,plain].map((text,i)=>({response_kind:'message',handling_status:'delivered',interaction_id:i,
    inbound_text:'Who?',response_text:text,metadata:meta}));
  const db={recentVoiceCalls:async()=>[{bot_id:'call',ended:new Date(date-1000).toISOString(),revision:'v1'}],
    listSlackConversationAudit:async()=>rows,getTranscript:async()=>({transcript,ended:true})};
  const store={...f.args.store,scan:async kind=>[...f.state].filter(([k])=>k.startsWith('collab:'+kind+':')).map(([key,value])=>({key,value}))};
  const q=require('../../src/runtime/interaction-quality').interactionQuality({db,store,now:f.args.now,
    financial:s=>s.includes('salary'),review:async sample=>{calls.push(sample);return {completed:'no'};}});
  await q.tick();
  assert.deepEqual(calls.map(c=>c.question),[plain]);
  assert.equal(calls[0].previous,undefined);
  const examples=await q.examples(date);
  assert.deepEqual(examples.map(c=>[c.surface,c.question,c.answer]),[['Zoom',plain,'Possibly.'],['Slack','Who?',plain]]);
});
