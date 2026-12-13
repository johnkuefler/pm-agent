'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {once}=require('node:events');
const {generateKeyPairSync,sign}=require('node:crypto');
const {createServer}=require('node:http');
const WebSocket=require('ws');
const {browserBridge}=require('../../src/runtime/browser-bridge');
const {rehearse}=require('../../src/runtime/browser-session');
const {network,samples,prepareView}=require('../../browser-worker/teamwork');
const {site}=require('../../browser-worker/settings');
const {provision}=require('../../scripts/prepare-training-project');

test('browser restricts navigation to selected training space and blocks real writes',()=>{
  const target=site+'/app/projects/'+samples.learn.id;
  assert.equal(network('GET',target,true,samples.learn),'read');
  for(const url of [site,site+'/app/projects/1',target+'/tasks',target.replace('https:','http:'),'https://example.org/'])
    assert.equal(network('GET',url,true,samples.learn),'deny');
  for(const method of ['PUT','PATCH','POST','DELETE'])
    assert.equal(network(method,site+'/tasks/123.json',false,samples.learn),'deny');
  assert.equal(network('GET','https://example.org/asset',false,samples.learn),'deny');
  assert.equal(network('POST',site+'/me/prefs.json',false,samples.learn),'local');
});
test('workspace controls are selected from real Teamwork navigation, never private rows or commits',()=>{
  const {pathFor,control}=require('../../browser-worker/workspace');
  assert.equal(network('GET',site+'/app/projects',true,null),'read');
  assert.equal(network('GET',site+'/app/projects/'+samples.launch.id,true,null),'deny');
  const link={tag:'A',id:'side-nav-time-button',label:'Time',href:site+'/app/time'};
  assert.equal(control(link),'Sidebar: Time');
  assert.equal(control({...link,id:'time-tab-user-timesheet',label:'My timesheet',href:site+'/app/time/user'}),'Tab: My timesheet');
  assert.equal(control({...link,label:'Private customer'}),undefined);
  assert.equal(control({...link,href:link.href+'?client=123'}),undefined);
  assert.equal(control({tag:'BUTTON',label:'Save',id:'save-button'}),undefined);
  for(const href of ['https://example.org/app/time',site+'/app/projects/789',site+'/app/tasks/123',site+'/app/finance']){
    assert.throws(()=>pathFor(href));
    assert.equal(control({...link,href}),undefined);
  }
});
test('project setup rejects arbitrary scenarios, wrong organization and duplicate projects',async()=>{
  await assert.rejects(provision('client',()=>assert.fail()),/Unknown/);
  await assert.rejects(provision('launch',async()=>({project:{company:{id:2}}})),/organization/);
  await assert.rejects(provision('launch',async method=>{
    assert.equal(method,'GET');
    return {project:{company:{id:1363189}},projects:[{name:'Nora training | Website launch'}]};
  }),/already exists/);
});
test('an unverified new project cannot be populated',async()=>{
  const writes=[];
  await assert.rejects(provision('creative',async(method,path,data)=>{
    if(method==='POST'){writes.push(path);assert.equal(data.project.notifyeveryone,false);return {id:87};}
    return {project:{company:{id:1363189},id:87,isBillable:true},projects:[]};
  }),/Inspect/);
  assert.deepEqual(writes,['/projects.json']);
});

test('worker proof, exclusive lease, release, and lost connection', {timeout:5000},async t=>{
  const server=createServer(),before=process.env.NORA_TEST_MODE;
  delete process.env.NORA_TEST_MODE;
  t.after(()=>{server.close();if(before===undefined)delete process.env.NORA_TEST_MODE;else process.env.NORA_TEST_MODE=before;});
  const {publicKey,privateKey}=generateKeyPairSync('ed25519');
  assert.equal(browserBridge(server,'broken'),null);
  const bridge=browserBridge(server,publicKey.export({format:'der',type:'spki'}).toString('base64'));
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const url='ws://127.0.0.1:'+server.address().port+'/ws/training';
  const bad=new WebSocket(url);
  const proof=sign(null,(await once(bad,'message'))[0],privateKey);
  bad.send(Buffer.alloc(64));await once(bad,'close');
  const stale=new WebSocket(url);
  await once(stale,'message');stale.send(proof);await once(stale,'close');
  assert.equal(bridge.ready(),false);
  await assert.rejects(bridge.run(()=>assert.fail()),/available/);
  const ws=new WebSocket(url);
  t.after(()=>ws.terminate());
  ws.send(sign(null,(await once(ws,'message'))[0],privateKey));
  assert.equal(String((await once(ws,'message'))[0]),'ready');
  const commands=[];
  ws.on('message',data=>{
    const {id,cmd}=JSON.parse(data);
    commands.push(cmd.op);
    if(cmd.op==='lost')return ws.terminate();
    ws.send(JSON.stringify({id,ok:true,result:17}));
  });
  assert.deepEqual(bridge.watch(),{phase:'idle'});
  let late,previousRpc;
  assert.equal(await bridge.run(async (rpc,show)=>{
    late=show;previousRpc=rpc;
    show('rehearsal',0,'Training project',view);
    assert.equal(bridge.watch().still,view.still);
    await assert.rejects(bridge.run(()=>assert.fail()),/available/);
    return rpc({op:'open'});
  }),17);
  late('recording',1,'List view',view);
  assert.deepEqual(bridge.watch(),{phase:'idle'});
  assert.deepEqual(commands,['open','close']);
  assert.equal(bridge.ready(),true);
  await bridge.run(async rpc=>{
    await assert.rejects(previousRpc({op:'open'}),/lease/);
    assert.equal(await rpc({op:'open'}),17);
  });
  assert.deepEqual(commands,['open','close','open','close']);
  await assert.rejects(bridge.run(async(rpc,show)=>{
    show('recording',1,'List view',view);
    throw Error('Planner offline');
  }),/offline/);
  assert.equal(bridge.ready(),true);
  assert.deepEqual(bridge.watch(),{phase:'idle'});
  assert.equal(commands.length,5);assert.equal(commands.at(-1),'close');
  await assert.rejects(bridge.run(rpc=>rpc({op:'lost'})),/disconnected/);
  assert.equal(bridge.ready(),false);
  assert.equal(bridge.watch().phase,'offline');
});

const view={view:'Table',options:['List view'],still:'/9j/abc',frames:[]};
test('an invented action, loop, invalid image, or aborted request never reaches capture',async()=>{
  const signal=AbortSignal.timeout(5000),ops=[];
  const rpc=async cmd=>{ops.push(cmd.op);return view;};
  assert.equal(await rehearse(rpc,'launch',()=> 'Save',signal),undefined);
  assert.equal(await rehearse(rpc,'launch',()=> 'List view',signal),undefined);
  await assert.rejects(rehearse(rpc,'launch',()=> 'List view',AbortSignal.abort()));
  await assert.rejects(rehearse(async()=>({...view,still:'not jpeg'}),'launch',()=> 'List view',signal),/observation/);
  assert.deepEqual(ops,['open','open','act']);
});
test('a different view or control during capture invalidates the rehearsal',async()=>{
  for(const changed of [{view:'Board'},{options:['Save']},{frames:[]}]){
    const rpc=async cmd=>cmd.op==='open'?view:{...view,frames:[view.still],pointer:{x:40,y:5},...(cmd.capture?changed:{})};
    const run=await rehearse(rpc,'learn',(_,actions)=>actions.length?'finish':'List view',AbortSignal.timeout(3000));
    await assert.rejects(run.record(),/changed/);
  }
});
test('a changed opening screen cannot be replayed just because a control has the same name',async()=>{
  for(const change of [{view:'Board'},{options:['List view','Other']},{example:{view:'Other'}}]){
    let opens=0,captures=0;
    const rpc=async cmd=>{
      if(cmd.op==='open')return ++opens===1?view:{...view,...change};
      if(cmd.capture)captures++;
      return {...view,frames:[view.still],pointer:{x:20,y:20}};
    };
    const run=await rehearse(rpc,'learn',(_,actions)=>actions.length?'finish':'List view',AbortSignal.timeout(3000));
    await assert.rejects(run.record(),/changed/);
    assert.equal(captures,0);
  }
});
test('cancellation while waiting for the last capture drops the clip and its preview',async()=>{
  const controller=new AbortController(),still='/9j/late',seen=[];
  const rpc=async cmd=>{
    if(cmd.capture)controller.abort();
    return {...view,still:cmd.capture?still:view.still,frames:[view.still],pointer:{x:20,y:20}};
  };
  const run=await rehearse(rpc,'learn',(_,a)=>a.length?'finish':'List view',controller.signal,
    (_phase,_step,_label,screen)=>seen.push(screen?.still));
  await assert.rejects(run.record(),{name:'AbortError'});
  assert.equal(seen.includes(still),false);
});
test('an empty training Table recovers through the same project List only',async()=>{
  const sample=samples.launch;
  for(const mode of ['healthy','empty','wrong project','unexpected tab','missing task','wrong destination']){
    let clicks=0,reads=0;
    const task={waitFor:async()=>{
      if(mode!=='healthy'&&(!clicks||mode==='missing task'))throw Object.assign(Error('no row'),{name:'TimeoutError'});
    }};
    const main={
      innerText:async()=>mode==='wrong project'?'Other':sample.title,
      getByText:(label,opts)=>{
        assert.equal(opts.exact,true);
        if(label===sample.task)return {first:()=>task};
        assert.equal(label,'List');
        return {filter:()=>({first:()=>({click:async()=>{clicks++;}})})};
      }
    };
    const check=()=>prepareView(main,sample,()=>{
      reads++;
      if(clicks)return mode==='wrong destination'?'Board':'List';
      return mode==='unexpected tab'?'Board':'Table';
    });
    if(mode==='empty'||mode==='healthy')assert.equal(await check(),mode==='empty');
    else await assert.rejects(check());
    assert.equal(clicks,['empty','missing task','wrong destination'].includes(mode)?1:0);
    if(mode==='healthy')assert.equal(reads,0);
  }
});
test('watch shows only validated stills and the active target, without changing the action path',async()=>{
  const preview=require('../../src/runtime/browser-preview').browserPreview();
  const views=[],commands=[];
  const point={x:77,y:123};
  const rpc=async cmd=>{
    commands.push(cmd.op);
    return cmd.op==='open'?{...view,positions:{'List view':{...point,token:'never'}}}:
      {...view,view:'List',frames:['/9j/transient'],pointer:point,private:'never'};
  };
  const run=await rehearse(rpc,'launch',(_,past)=>past.length?'finish':'List view',AbortSignal.timeout(3000),
    (...args)=>{preview.show(...args);views.push(preview.read());});
  await run.record();
  assert.deepEqual(commands,['open','act','open','act']);
  assert.deepEqual(views.filter(v=>v.point).map(v=>[v.phase,v.step,v.point]),[
    ['rehearsal',1,point],['recording',1,point]]);
  assert.doesNotMatch(JSON.stringify(views),/transient|never|positions|private/);
  assert.deepEqual(views.filter(v=>!v.still).map(v=>v.phase),['rehearsal','recording']);
  assert.equal(preview.read(views.at(-1).revision).still,undefined);
  for(const bad of [{view:'login'},{still:'bad'},{view:'settings'}]){
    preview.show('recording',1,'List view',{...view,...bad});
    assert.equal(preview.read().still,undefined);
  }
  preview.clear();
});
