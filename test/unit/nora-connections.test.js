'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {vault}=require('../../browser-worker/vault');
const {connections}=require('../../browser-worker/connections');
const {command,summary,registerConnections}=require('../../src/routes/connections');

function seal({nonce,spki},payload){
  const key=crypto.randomBytes(32),iv=crypto.randomBytes(12);
  const wrapped=crypto.publicEncrypt({key:Buffer.from(spki,'base64'),type:'spki',format:'der',oaepHash:'sha256'},key);
  const c=crypto.createCipheriv('aes-256-gcm',key,iv);
  c.setAAD(Buffer.from('nora:connections:v1'));
  return Buffer.concat([wrapped,iv,c.update(JSON.stringify({nonce,...payload})),c.final(),c.getAuthTag()]).toString('base64');
}
function setup(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'nora-connection-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const key=crypto.randomBytes(32).toString('base64');
  const store=vault(dir,key);
  const save=(platform='teamwork')=>command({action:'save',box:seal(store.ticket(),{
    action:'save',platform,email:'training@example.org',password:'sample-private-value',label:'Design training'
  })});
  return {dir,key,store,save};
}
test('encrypted input is single use, bound to action and hidden even after a restart',async t=>{
  const {dir,key,store,save}=setup(t);
  const s=save(),api=connections(store);
  const data=await api.manage(s);
  assert.doesNotMatch(JSON.stringify(summary(data)),/training@|sample-private/);
  await assert.rejects(api.manage(s),/Expired/);
  assert.throws(()=>store.open(save().box,'verify'));
  const file=path.join(dir,'connections.v1');
  const bytes=fs.readFileSync(file);
  assert.doesNotMatch(bytes.toString(),/training@|sample-private/);
  assert.equal(vault(dir,key).read().teamwork.password,'sample-private-value');
  bytes[14]^=1;fs.writeFileSync(file,bytes);
  assert.throws(()=>store.read());
});
test('session expiry triggers one renewal, pause clears access, and reserved credentials cannot navigate',async t=>{
  const {store,save}=setup(t);
  let attempts=0;
  const api=connections(store,async()=>({session:{version:++attempts}}),async(_,session)=>({
    perform:async()=>{if(session.version===1)throw Error('expired');return 'screen';},
    signedOut:()=>true,close:async()=>{}
  }));
  const id='teamwork';
  const r=await api.manage(save('reserve'));
  await assert.rejects(api.manage({action:'test',id:r.accounts[0].id}));
  await api.manage(save());
  const records=store.read();records.teamwork.session={version:1};store.write(records);
  attempts++;
  assert.equal((await api.open('learn')).first,'screen');
  assert.equal(attempts,2);
  await api.manage({id,action:'pause'});
  assert.equal(store.read().teamwork.session,null);
  await assert.rejects(api.open('learn'));
  await assert.rejects(api.manage({id,action:'test'}));
  await api.manage({id,action:'remove'});
  assert.equal(store.read().teamwork,undefined);
});
test('human challenge stays out of saved records, failed sign-in cannot loop from DMs',async t=>{
  const {store,save}=setup(t);
  let n=0;
  const api=connections(store,async()=>{n++;return {verify:async()=>{throw Error('expired');},close:async()=>{}};});
  await api.manage(save());
  const id='teamwork',chk=await api.manage({action:'test',id});
  assert.equal(chk.accounts[0].state,'challenge');
  const box=seal(chk,{action:'verify',code:'004578'});
  await assert.rejects(api.manage({action:'verify',id,box}));
  assert.doesNotMatch(JSON.stringify(store.read()),/004578/);
  await assert.rejects(api.open('launch'));
  await assert.rejects(api.manage({action:'test',id}));
  assert.equal(n,1);
});
test('operator route rejects ambient auth, plaintext and arbitrary instructions',async t=>{
  const app=require('express')(),auth=require('../../src/middleware/auth');
  const orig={...process.env};
  process.env.NORA_API_KEY='fake-key';process.env.DASHBOARD_PASSWORD='test-operator';
  const calls=[];
  app.use(require('express').json());
  registerConnections(app,{...auth,browserTasks:{list:async()=>[],decide:async()=>false},bridge:{watch:()=>({phase:'idle'}),ready:()=>true,run:fn=>fn(cmd=>{
    calls.push(cmd);return {accounts:[],nonce:'f'.repeat(48),spki:'A'.repeat(560),secret:'hidden'};
  })}});
  const server=app.listen(0,'127.0.0.1');
  t.after(()=>{server.close();for(const k of ['NORA_API_KEY','DASHBOARD_PASSWORD']){
    if(orig[k]===undefined)delete process.env[k];else process.env[k]=orig[k];
  }});
  await require('node:events').once(server,'listening');
  const url='http://127.0.0.1:'+server.address().port+'/admin/connections';
  const headers={Authorization:'Bearer fake-key','Content-Type':'application/json'};
  assert.equal((await fetch(url,{headers})).status,401);
  assert.equal((await fetch(url+'/watch',{headers})).status,401);
  assert.equal((await fetch(url+'/approvals',{headers})).status,401);
  assert.equal((await fetch(url+'/approvals',{headers,method:'POST',body:'{}'})).status,401);
  headers['X-Nora-Operator-Token']=auth.createOperatorToken();
  assert.deepEqual(await (await fetch(url+'/approvals',{headers})).json(),[]);
  assert.equal((await fetch(url+'/approvals',{headers,method:'POST',body:'{}'})).status,409);
  const view=await fetch(url+'/watch',{headers});
  assert.equal(view.headers.get('cache-control'),'no-store');
  assert.deepEqual(await view.json(),{phase:'idle'});
  assert.equal((await fetch(url+'/watch',{headers,method:'POST'})).status,404);
  assert.deepEqual(calls,[]);
  assert.equal((await fetch(url+'?key=fake-key',{headers})).status,401);
  for(const body of [{action:'test',id:'other'},{action:'save',password:'unsafe'},{action:'act',label:'Save'},{action:'test',id:'teamwork',url:'example'}]){
    assert.equal((await fetch(url,{method:'POST',headers,body:JSON.stringify(body)})).status,400);
  }
  const data=await (await fetch(url,{headers})).json();
  assert.equal(data.secret,undefined);
  assert.deepEqual(calls,[{op:'connections',action:'status'}]);
});

test('an in-flight sign-in cannot attach a session or challenge to a paused or replaced account',async t=>{
  const {store,save}=setup(t),id='teamwork';
  for(const change of ['pause','save'])for(const result of ['session','challenge']){
    const started=Promise.withResolvers(),late=Promise.withResolvers();
    let closed=0,opened=0;
    const api=connections(store,()=>{started.resolve();return late.promise;},async()=>{
      opened++;
      return {perform:async()=>({view:'List'}),close:async()=>{}};
    });
    await api.manage(save());
    const attempt=api.manage({action:'test',id});
    await started.promise;
    await api.manage(change==='save'?save():{action:change,id});
    const expected=store.read();
    late.resolve(result==='session'?{session:{old:true}}:{verify:()=>assert.fail(),close:async()=>{closed++;}});
    await assert.rejects(attempt,/changed/);
    assert.deepEqual(store.read(),expected);
    assert.equal(opened,0);
    assert.equal(closed,result==='challenge'?1:0);
    await api.manage({action:'remove',id});
  }
});
test('a paused connection drops a late opening frame and closes its training session',async t=>{
  const {store,save}=setup(t),started=Promise.withResolvers(),late=Promise.withResolvers();
  let closed=0;
  const api=connections(store,()=>assert.fail(),async()=>({
    perform:()=>{started.resolve();return late.promise;},signedOut:()=>false,close:async()=>{closed++}
  }));
  await api.manage(save());
  const entries=store.read();entries.teamwork.session={old:true};store.write(entries);
  const opening=api.open('learn');
  await started.promise;
  await api.manage({action:'pause',id:'teamwork'});
  late.resolve({view:'List'});
  await assert.rejects(opening,/changed/);
  assert.equal(store.read().teamwork.state,'paused');
  assert.equal(closed,1);
});
