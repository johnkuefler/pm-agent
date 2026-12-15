'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const {feed,receive,binding,evidence}=require('../../src/runtime/pm/github');
const {key}=require('../../src/runtime/pm/manager');
const {classify}=require('../../src/runtime/pm/delivery');
const now=Date.now(),sec=Math.floor(now/1000);
const {publicKey,privateKey}=crypto.generateKeyPairSync('rsa',{modulusLength:2048});
const load=async()=>[{...publicKey.export({format:'jwk'}),kid:'sample'}];
const c={github:binding({repo:'company/product',id:101,owner:200}),project:'12',team:'T3',person:'5',sponsor:'U123',nora:'6'};
const commit={kind:'commit',sha:'a'.repeat(40),at:new Date(now).toISOString(),title:'Update title',branch:'dev',tasks:['123456','556677']};
const body={project:c.project,repo:c.github.repo,id:101,changes:[commit],observed:now};
const data=Buffer.from(JSON.stringify(body));
function sign(overrides={},raw=data){
  const claims={iss:'https://token.actions.githubusercontent.com',repository:c.github.repo,
    repository_id:'101',repository_owner_id:'200',repository_visibility:'private',
    ref_type:'branch',ref:'refs/heads/dev',event_name:'push',
    workflow_ref:'company/product/.github/workflows/nora-progress.yml@refs/heads/dev',
    nbf:sec-5,iat:sec-5,exp:sec+300,aud:'nora-pm:github:'+crypto.createHash('sha256').update(raw).digest('hex'),...overrides};
  const enc=a=>Buffer.from(JSON.stringify(a)).toString('base64url');
  const msg=enc({alg:'RS256',kid:'sample'})+'.'+enc(claims);
  return msg+'.'+crypto.sign('RSA-SHA256',Buffer.from(msg),privateKey).toString('base64url');
}
function fixture(){
  const pm={owner:c.nora,config:c};
  const db=new Map([[key(c.project),pm]]);
  const store={read:async k=>db.get(k),update:async(k,fn)=>{
    const next=fn(db.get(k));if(next)db.set(k,next);return {changed:!!next};
  }};
  return {store,pm,now:()=>now,financial:x=>x.includes('confidential')};
}
test('signed feed binds the exact snapshot, branch, repo, workflow, project, owner and time',async()=>{
  const deps=fixture();
  for(const override of [{repository:'another/project'},{repository_id:'12'},{repository_owner_id:'9'},
    {repository_visibility:'public'},{ref:'refs/heads/other'},{event_name:'pull_request'},{iat:sec-400},
    {workflow_ref:'other'},{aud:'other'},{iss:'other'},{exp:sec-1},{nbf:sec+999}])
    await assert.rejects(receive(deps,sign(override),data,load));
  await assert.rejects(receive(deps,sign(),Buffer.from(data+' '),load));
  const token=sign().split('.');token[2]='z'+token[2].slice(2);
  await assert.rejects(receive(deps,token.join('.'),data,load));
  for(const overrides of [{project:'9'},{id:2},{repo:'a/b'},{observed:0},{changes:[{...commit,sha:'../evil'}]}]){
    const raw=Buffer.from(JSON.stringify({...body,...overrides}));
    await assert.rejects(receive(deps,sign({},raw),raw,load));
  }
  assert.equal(await deps.store.read(feed(c)),undefined);
  deps.pm.paused=true;await assert.rejects(receive(deps,sign(),data,load));
  deps.pm.paused=false;deps.pm.owner='4';await assert.rejects(receive(deps,sign(),data,load));
});
test('duplicates and older deliveries cannot roll back evidence, stale reports drop out',async()=>{
  const deps=fixture();
  assert(await receive(deps,sign(),data,load));
  assert.equal(await receive(deps,sign(),data,load),false);
  const older=Buffer.from(JSON.stringify({...body,observed:now-1}));
  assert.equal(await receive(deps,sign({},older),older,load),false);
  const saved=await deps.store.read(feed(c));
  assert.equal(saved.observed,now);
  assert.equal(evidence(c,saved,[],now+7200001).gap,'github_stale');
  assert.equal(evidence(c,saved,[],saved.expires).rows.length,0);
  assert.notEqual(feed(c),feed({...c,sponsor:'U5'}));
});
test('only authorized task matches, safe fields and canonical GitHub links reach planning',async()=>{
  const deps=fixture();
  const changes=[{...commit,patch:'do not store',url:'https://evil.invalid'},
    {...commit,kind:'pr',title:'confidential',status:'merged',number:7},
    {...commit,kind:'deployment',branch:'test',status:'success',number:8}];
  const raw=Buffer.from(JSON.stringify({...body,changes}));
  await receive(deps,sign({},raw),raw,load);
  const saved=await deps.store.read(feed(c));
  assert.doesNotMatch(JSON.stringify(saved),/evil|do not store|confidential/);
  const task={id:'123456',list:'1',title:'Pending',description:'',done:false};
  const {rows}=evidence(c,saved,[task],now);
  assert.deepEqual(rows[0].matched,['123456']);
  assert.equal(rows[1].link,'https://github.com/company/product/pull/7');
  assert.match(rows[2].text,/deployment.*test.*success/);
  assert.deepEqual(rows[1].fact.deploymentsForThisChange,[{environment:'test',result:'success'}]);
  assert.deepEqual(rows[1].fact.linkedWork,[{title:'Pending',state:'open'}]);
  const handoff=evidence(c,saved,[{...task,stages:[{key:'7/9',name:'Client Review'}]}],now).rows[1];
  assert.deepEqual(handoff.fact.linkedWork[0].stages,['Client Review']);
  assert.match(handoff.text,/Client Review/);
  assert.doesNotMatch(JSON.stringify(rows.map(r=>r.fact)),/123456|aaaaaaa|556677/);
  const prod={...saved.rows[2],sha:'b'.repeat(40),branch:'production',at:new Date(now-5000).toISOString()};
  const comparison=evidence(c,{...saved,rows:[...saved.rows,prod]},[],now).deploymentFacts;
  assert.deepEqual(comparison[0].timing,['test deployment record is more recent than production']);
  const compare=require('../../src/runtime/pm/github').comparison;
  const report=evidence(c,{...saved,rows:[prod,...saved.rows]},[],now);
  const summary=compare(report,['production','test'],'America/Chicago');
  assert.match(summary.answer,/Different revisions.*\ntest \/ success .*\nproduction \/ success/);
  assert.equal(summary.links[0],rows[2].link);
  assert.equal(compare({...report,gap:'github_stale'},['test'],'UTC'),undefined);
  assert.equal(compare(report,['unverified'],'UTC'),undefined);
  prod.sha=commit.sha;
  assert.match(compare(evidence(c,{...saved,rows:[prod,...saved.rows]},[],now),['production','test'],'UTC').answer,/Same revision/);
  const {cite}=require('../../src/runtime/pm/github');
  assert.deepEqual(cite(rows,['src_2','src_2','src_1','src_3','untrusted']),[rows[1].link,rows[0].link]);
  assert.doesNotMatch(JSON.stringify(rows),/556677/);
  let input;
  const r=await classify({c:{...c,delivery:{workLists:['1'],watchLists:[],qaLists:[]}},
    snap:{base:{project:{},tasks:[task],comments:[]},restricted:{tasks:[],comments:[]}},now,
    sources:rows,receipts:[],infer:async(_,v)=>{input=v;return {order:['123456'],qa:[{task:task.id,stage:'accepted'}]};}});
  assert.equal(input.engineering.length,3);
  assert.deepEqual(r.qa,{});assert.equal(task.done,false);
});
