'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {studio,entry,freeze,validate}=require('../../browser-worker/studio');
const {destination,practice}=require('../../src/surfaces/slack/tutorial/studio');
const url='https://example.org/tool/';
const action={verb:'type',x:25,y:90,value:'Plan copy',label:'Fill out a draft',setup:false};
const point={...action,verb:'point',value:'',label:'Point to the visible result'};
test('only a single safe attested public destination, never a model-supplied navigation',()=>{
  assert.equal(destination('show me <'+url+'>.').url,url);
  assert.equal(destination('record '+url+' and '+url),undefined);
  for(const raw of [url+'?id=test',url+'#key','http://example.org/',url+'logout',url+'token/xyz',
    'https://user@example.org/','https://localhost/','https://127.0.0.1/','https://example.railway.app/',
    'https://example.org:9000/','https://site.teamwork.com/','https://example.org/%61dmin/']){
    assert.throws(()=>entry(raw));
    assert.equal(destination('Make a video on '+raw),undefined);
  }
});
test('cut before a reversal and hold the verified result without another action',async()=>{
  const {cut}=require('../../src/surfaces/slack/tutorial/studio');
  const clips=['both','active','completed'].map((s,i)=>({label:s,pointer:{},frames:['from'+i,s]}));
  const result=await cut(clips,'Hide finished work',async(_,data,images)=>{
    assert.deepEqual(images,['from0','both','active','completed']);
    return {end:2};
  });
  assert.deepEqual(result.at(-1).frames,['active']);
  assert.equal(result.at(-1).pointer.still,true);
  assert.equal(result.some(c=>c.label==='completed'),false);
  for(const end of [0,4,1.5])assert.equal(await cut(clips,'',async()=>({end})),undefined);
});
test('offline exercise fetches static assets before input with scripts off by default',async()=>{
  for(const approved of [true,false]){
    const seen=[];
    const bundle=await freeze(url,async u=>{
      seen.push(u.href);
      if(u.href===url)return {status:200,type:'text/html',html:'<link href="skin.css"><script src="app.js"></script><script src="https://other.org/tracker.js"></script><script src="steal.js?field=value"></script><img src="test.png">'};
      return {status:200,type:u.href.endsWith('css')?'text/css':'text/javascript',html:'sample'};
    },approved?[url]:[]);
    assert.deepEqual(seen,[url,url+'skin.css',...(approved?[url+'app.js']:[])]);
    const policy=bundle.assets.get(url).headers['Content-Security-Policy'];
    assert.match(policy,/connect-src 'none'/);
    assert.match(policy,/form-action 'none'/);
    assert.equal(bundle.scripts,approved);
  }
});
test('no navigation, scripts, upload, secrets, privileged shortcuts or out-of-bounds input',()=>{
  for(const patch of [{verb:'goto'},{verb:'execute'},{verb:'upload'},{verb:'key',value:'Control+v'},
    {value:'a@example.org'},{value:'<img>'},{value:'account password'},{value:'https://example.org/'},
    {value:'x'.repeat(401)},{x:-1},{y:620},{x:1184},{verb:'drag',endX:9999,endY:34}]){
    assert.throws(()=>validate({...action,...patch}));
  }
  validate({...action,value:'> Draft launch plan'});
});
test('fresh exercise per replay, discard data on teardown and reject stale controls',async()=>{
  let closed=0;
  const assets=new Map([[url,{}]]);
  const instance=await studio(url,async()=>({assets}),async()=>({
    observe:async()=>({revision:'a'}),act:async()=>({revision:'b'}),close:async()=>{closed++}
  }));
  const open={op:'studioOpen',url};
  await instance.perform(open);
  await assert.rejects(instance.perform({op:'studioAct',revision:'old',action}));
  await assert.rejects(instance.perform({...open,url:url+'other'}));
  await instance.perform({op:'studioAct',revision:'a',action});
  await instance.perform(open);
  await instance.close();
  assert.equal(closed,2);assert.equal(assets.size,0);
});
test('practice replays setup invisibly, verifies real effects, stops on revocation or divergence',async()=>{
  for(const mode of ['ok','stale','late','no effect','revoked','only pointing','partial']){
    const controller=new AbortController();
    let round=0,value='';
    const actions=[{...action,setup:true,control:1}, {...action,control:1,value:'Review draft'},point];
    if(mode==='only pointing')actions.splice(0,2);
    if(mode==='partial')actions.splice(2,1,{verb:'unsupported'});
    const execute=()=>practice({source:{url},signal:controller.signal,current:()=>mode!=='revoked',
      safe:s=>typeof s==='string',ask:async()=>actions.shift(),rpc:async cmd=>{
        if(cmd.op==='studioOpen'){round++;value='';}
        else if(cmd.action.verb==='type'){
          assert.equal(cmd.action.x,52);
          if(mode!=='no effect')value=mode==='stale'&&round===2?'wrong':cmd.action.value;
        }
        if(mode==='late'&&round===2&&cmd.action?.verb==='point')controller.abort();
        return {revision:'view'+value,still:'/9j/'+value,controls:[{type:'text',x:52,y:93,value}]};
      }});
    if(mode==='late'){await assert.rejects(execute(),{name:'AbortError'});continue;}
    if(mode==='stale'){await assert.rejects(execute(),/replay/);continue;}
    const clips=await execute();
    if(mode!=='ok'){assert.equal(clips,undefined);continue;}
    assert.equal(round,2);assert.equal(clips.length,2);
    assert.deepEqual(clips[0].frames,['/9j/Plan copy','/9j/Review draft']);
  }
});
