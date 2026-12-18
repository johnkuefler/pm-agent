'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {enroll,policy,openSite,valid}=require('../../browser-worker/approved-site');
const {fileId,page}=require('../../scripts/authorize-drive-file');
const {readRequest}=require('../../src/surfaces/slack/browser-fallback');
const origin='https://example.org',desk=origin+'/desk',save=origin+'/save';
const viewer='T123:U123',input={label:'Support',email:'worker',password:'test-password',pages:[desk,save],actors:[viewer]};
const ok={status:200,type:'text/html',html:'<main>Work queue</main>'};
const basic=async(u,b,a,s)=>{
  if(s.basic)return ok;
  s.capture([],'Basic realm="Example"');
  return {status:401};
};
test('Drive setup limits the Picker to a single official file ID',()=>{
  const id='1a2345678901234567890';
  assert.equal(fileId('https://docs.google.com/spreadsheets/d/'+id+'/edit?gid=3'),id);
  assert.equal(fileId('https://drive.google.com/file/d/'+id+'/view'),id);
  for(const url of ['http://docs.google.com','https://docs.google.com.example.org','https://user@docs.google.com'])
    assert.throws(()=>fileId(url+'/document/d/'+id+'/edit'));
  assert.throws(()=>fileId('https://drive.google.com/drive/folders/'+id));
  assert.ok(page(id,'123').includes("setFileIds('"+id+"')"));
  assert.throws(()=>page(id,"1'"));
});
test('fallback requires an explicit reading request and refuses private or action links',()=>{
  const inspect=s=>readRequest(s,t=>t.includes('salary'));
  assert.ok(inspect('Please compare <https://example.org/a> and <https://example.net/b>'));
  for(const s of ['Here is '+desk,'Do not open or review '+desk,'Check and send '+desk,'check '+desk+'?code=abc',
    'review https://drive.google.com/file/d/a','review https://127.0.0.1/','read '+origin+'/logout','check salary '+desk])
    assert.equal(inspect(s),false,s);
});
test('operator can authorize only exact HTTPS pages, named staff and an explicit form endpoint',()=>{
  for(const change of [{actors:[]},{actors:['all']},{actors:['U123']},{login:'https://other.org/login'},
    {login:origin+'/submit'},{pages:[desk,origin+'/reset']},{submit:origin+'/other'},
    {pages:[desk,'https://other.org/page']},{pages:[desk+'?key=h']},{pages:['http://example.org/page']}])
    assert.throws(()=>policy({...input,...change}));
  assert.equal(policy(input).submit,null);
  assert.equal(policy({...input,submit:save}).submit,save);
});
test('basic login requires a server challenge before one approved sign-in',async()=>{
  const site=await enroll(input,basic);
  assert.equal(site.basic,Buffer.from('worker:test-password').toString('base64'));
  assert.equal(site.password,undefined);
  let calls=0;
  await assert.rejects(enroll(input,async()=>{calls++;return ok;}));
  assert.equal(calls,1);
});
test('operator-only sign-in retains only the session, refuses cross-site redirects and challenges',async()=>{
  const login=origin+'/login';
  const parse=async()=>({hidden:[['csrf','nonce']],user:'who',pass:'pass'});
  const fixture=async(u,body,asset,s)=>{
    if(body){
      assert.equal(u.href,login);
      assert.equal(body,'csrf=nonce&who=worker&pass=test-password');
      s.capture(['sid=abc; Path=/; HttpOnly']);
      return {status:302,location:'/desk'};
    }
    if(u.href===desk&&!s)return {status:302,location:'/login'};
    if(u.href===desk)assert.equal(s.cookie,'sid=abc');
    return ok;
  };
  await assert.rejects(enroll({...input,login},async()=>ok,parse),/requirement unverified/);
  const site=await enroll({...input,login},fixture,parse);
  assert.equal(site.cookie,'sid=abc');
  assert.doesNotMatch(JSON.stringify(site),/test-password|csrf|nonce/);
  await assert.rejects(enroll({...input,login},async(...a)=>({...await fixture(...a),location:'https://elsewhere.org'}),parse));
  await assert.rejects(enroll(input,async(...a)=>({...await basic(...a),html:'one-time-code'})));
});
test('a grant is bound to its requester, exact pages, form destination and current session',async()=>{
  const item=await enroll({...input,submit:save},basic);
  const data={[item.grant]:item},store={read:()=>data};
  const calls=[];
  const get=async(u,b,a,session)=>{assert.equal(session,item);calls.push(u.href);return ok;};
  const open=async(urls,{get})=>({close(){},async perform({op,url}){
    await get(new URL(url),op==='submitForm'?'field=test':null);
    return {text:'Report',links:[{url:desk},{url:origin+'/other'}],forms:[{destination:save},{destination:desk}]};
  }});
  const start=(extra={})=>openSite(store,{urls:[desk],viewer,...extra},get,open);
  for(const change of [{viewer:null},{viewer:'T123:U2'},{grant:'changed'},{urls:[desk,origin+'/other']},{urls:[desk,'https://other.example/page']}])
    await assert.rejects(start(change));
  const preview=await start();
  const view=await preview.perform({op:'webStart',url:desk});
  assert.equal(view.grant,item.grant);
  assert.deepEqual(view.links,[{url:desk}]);
  assert.deepEqual(view.forms,[{destination:save}]);
  assert.doesNotMatch(JSON.stringify(view),/basic|password|cookie/);
  await assert.rejects(preview.perform({op:'submitForm',url:save}));
  const approved=await start({grant:item.grant});
  await assert.rejects(approved.perform({op:'submitForm',url:desk}));
  await approved.perform({op:'submitForm',url:save});
  assert.equal(valid(store,item.grant,viewer),true);
  delete data[item.grant];
  assert.equal(valid(store,item.grant,viewer),false);
  await assert.rejects(approved.perform({op:'webNext',url:desk}));
  await assert.rejects(start({grant:item.grant}));
  assert.deepEqual(calls,[desk,save]);
});
