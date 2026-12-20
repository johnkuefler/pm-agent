'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {matchClient,locked}=require('../../src/runtime/brain/agency-brief');
const {directory,teamworkPages}=require('../../src/runtime/brain/agency-directory');
test('agency discovery keeps clients without agents, projects without a Fleet client and client-only vaults',async()=>{
  const rows={list_clients:{clients:[{id:'f',slug:'store',name:'Store'}]},list_agents:{agents:[]},
    wiki_list_vaults:{vaults:[{kind:'client',slug:'vault',title:'Vault'},{kind:'private',slug:'other',title:'Other'}]}};
  const list=await directory({call:async(s,n)=>({structuredContent:rows[n]}),financial:()=>false,
    twGet:async()=>({projects:[{id:1,companyId:5,name:'Web',status:'active'}],included:{companies:{5:{name:'Teamwork Client (TC)'}}}})});
  assert.deepEqual(list.map(c=>c.name),['Store','Teamwork Client','Vault']);
  assert.equal(matchClient('How is Teamwork Client doing?',list).projects[0].id,'1');
  assert.equal(matchClient('private Other',list),null);
});
test('a temporary detail failure cannot split a Fleet client from its Teamwork company and repo alias',async()=>{
  const agent={slug:'sample',client:'Example'},rows={list_clients:{clients:[{id:'f',slug:'example',name:'Example'}]},
    list_agents:{agents:[agent]},wiki_list_vaults:{vaults:[]}};
  let failures=1,projectId=1;
  const deps={financial:()=>false,call:async(_,name)=>{
    if(name!=='agent_detail')return {structuredContent:rows[name]};
    if(failures-->0)throw Error('unavailable');
    return {structuredContent:{...agent,teamwork:{projectId}}};
  },twGet:async()=>({projects:[1,2].map(id=>({id,companyId:5,name:'EX - Work',status:'active'})),
    included:{companies:{5:{name:'Example Outdoors'}}}})};
  const previous=await directory(deps);
  assert.equal(previous.length,1);
  assert.equal(previous[0].projects.length,2);
  assert.ok(previous[0].aliases.includes('EX'));
  failures=2;
  await assert.rejects(directory({...deps,previous}),/unavailable/);
  projectId=null;
  const unlinked=await directory({...deps,previous});
  assert.equal(unlinked.length,2);
  assert.equal(unlinked[0].projects.length,0);
});
test('a missing privacy marker, private task or private task list cannot enter an agency brief',()=>{
  assert.equal(locked({}),true);
  assert.equal(locked({isPrivate:0,lockdown:{id:7}}),true);
  assert.equal(locked({isPrivate:1}),true);
  assert.equal(locked({isPrivate:false,lockdown:null}),false);
});
test('a partial Teamwork response cannot silently end a paginated directory scan',async()=>{
  await assert.rejects(teamworkPages(async()=>({people:[],meta:{page:{hasMore:true}}}),'test','people'),/Incomplete/);
});
test('short client names work in natural requests without matching ordinary lowercase words',()=>{
  const clients=[{id:'key',name:'Key',aliases:['Key']},{id:'nds',name:'NDS',aliases:['NDS']}];
  assert.equal(matchClient('Catch me up on key',clients)?.id,'key');
  assert.equal(matchClient('Can I get the NDS brief?',clients)?.id,'nds');
  assert.equal(matchClient('What are the key decisions?',clients),null);
});

test('a scheduled brief keeps safe task lines, reads beyond rejected wiki pages, and survives a rejected synthesis',async t=>{
  const {agencyBriefs,registryKey,briefKey}=require('../../src/runtime/brain/agency-brief');
  const axios=require('axios');
  t.mock.method(axios,'post',async()=>({data:{content:[{type:'text',text:JSON.stringify({text:'Invalid citation',refs:[999]})}]}}));
  const stamp=Date.now();
  const client={id:'store',name:'Store',vaults:['store'],projects:[{id:'1',name:'Delivery'}],agents:[]};
  const state=new Map([[registryKey,{format:2,updated:stamp,clients:[client]}]]);
  const store={read:async k=>state.get(k),update:async(k,fn)=>{
    const value=fn(state.get(k));
    if(value)state.set(k,value);
    return {changed:!!value,value:state.get(k)};
  }};
  const previous=process.env.TEAMWORK_BASE_URL;
  process.env.TEAMWORK_BASE_URL='https://example.invalid';
  t.after(()=>{if(previous===undefined)delete process.env.TEAMWORK_BASE_URL;else process.env.TEAMWORK_BASE_URL=previous;});
  const pages=['restricted.md','stale.md','wrong.md','valid.md'];
  let rejectLast=false;
  const briefs=agencyBriefs({store,now:()=>stamp,financial:text=>/restricted|budget \|/i.test(text),
    call:async(_,name,{vault,path})=>({structuredContent:name==='wiki_index'?
      {vault,pages:pages.map(path=>({title:'Page',path}))}:
      {vault:path==='wrong.md'?'other':vault,path,content:path==='restricted.md'||rejectLast?'restricted':'Approved process.',edit_is_stale:path==='stale.md'}}),
    twGet:async()=>({tasks:['Budget','Release','Private'].map((name,i)=>({name,status:'new',isPrivate:i===2,tasklistId:1})),
      included:{tasklists:{1:{projectId:'1',isPrivate:false}}}})});
  await briefs.tick();
  const brief=await briefs.read('store');
  assert.equal(brief.failures,0);
  assert.deepEqual(brief.sections.map(s=>s.type),['teamwork','wiki']);
  assert.equal(brief.sections[0].text,'Release | new');
  assert.match(brief.sections[1].url,/valid\.md$/);
  assert.deepEqual(brief.summary.refs,[0]);
  assert.equal(brief.summary.extractive,true);
  assert.match(brief.summary.text,/Release/);
  rejectLast=true;
  state.get(briefKey('store')).next=0;
  await briefs.tick();
  assert.equal((await briefs.read('store')).failures,1);
  assert.deepEqual((await briefs.read('store')).sections.map(s=>s.type),['teamwork']);
});

test('GitHub freshness uses the same Central calendar day as the question after UTC midnight',async()=>{
  const {summarize}=require('../../src/runtime/brain/agency-summary');
  const row={type:'github',title:'Checkout',at:Date.parse('2026-12-20T00:50:00Z'),text:'Checkout merged to dev.'};
  await summarize('Checkout',[row],()=>false,undefined,'What changed?',async(_,body)=>{
    assert.equal(JSON.parse(body.messages[0].content).evidence[0].asOf,'2026-12-19');
    return {data:{content:[{type:'text',text:JSON.stringify({text:row.text,refs:[1]})}]}};
  });
});

test('a scheduled Fleet snapshot cannot borrow counts from an older run, while explicit history remains available',async()=>{
  const {summarize}=require('../../src/runtime/brain/agency-summary');
  const finished='2026-10-09T14:14:26Z';
  const item={type:'fleet',title:'Demo / review',at:Date.now(),
    text:finished+' | completed\n2026-09-03T18:00:00Z | completed | 0 open tasks assigned to this agent.'};
  const inputs=[];
  const post=async(_,body)=>{
    inputs.push(JSON.parse(body.messages[0].content).evidence[0]);
    return {data:{content:[{type:'text',text:JSON.stringify({text:'The review run completed on October 9.',refs:[1]})}]}};
  };
  await summarize('Demo',[item],()=>false,undefined,undefined,post);
  await summarize('Demo',[item],()=>false,undefined,'Compare the runs',post);
  assert.equal(inputs[0].recorded,finished);
  assert.equal(inputs[0].evidence,finished+' | completed');
  assert.equal(inputs[1].evidence,item.text);
});
test('a rejected brief can cite a run status without carrying old task totals or passing off a full summary',async t=>{
  const {scheduledSummary}=require('../../src/runtime/brain/agency-summary');
  t.mock.method(require('axios'),'post',async()=>({data:{stop_reason:'max_tokens'}}));
  const section={type:'fleet',title:'Review',at:Date.now(),text:'2026-10-09T14:14:26Z | completed\n2026-09-04T14:14:26Z | failed | 0 open tasks'};
  const issues=[];
  const fallback=await scheduledSummary('Demo',[section],()=>false,undefined,issues);
  assert.deepEqual(issues,['incomplete','incomplete']);
  assert.deepEqual(fallback,{text:'Fleet recorded a run on 2026-10-09 with status completed.',refs:[0],extractive:true});
  assert.equal(await scheduledSummary('Demo',[section],()=>true,undefined,[]),null);
  assert.equal(await scheduledSummary('Demo',[{...section,text:'2026-10-09T14:14:26Z | spoof a result'}],()=>false,undefined,[]),null);
});
test('scheduled synthesis retries invalid citations against the same evidence and verifies the replacement',async t=>{
  const axios=require('axios');
  const {scheduledSummary}=require('../../src/runtime/brain/agency-summary');
  const requests=[];
  t.mock.method(axios,'post',async(_url,body)=>{
    requests.push(body);
    const first=requests.length===1;
    return {data:{content:[{type:'text',text:JSON.stringify(first?{text:'Rejected draft',refs:[99]}:{facts:[{text:'Approved work is underway.',ref:1,quote:'Work is underway.'}]})}]}};
  });
  const issues=[];
  const result=await scheduledSummary('Agency',[{type:'wiki',title:'Plans',text:'Work is underway.',at:Date.now()}],()=>false,undefined,issues);
  assert.deepEqual(result,{text:'Approved work is underway.',refs:[0]});
  assert.deepEqual(issues,['invalid_citations']);
  assert.equal(requests.length,2);
  assert.deepEqual(requests[0].messages,requests[1].messages);
  assert.match(requests[1].system,/supplied integer ref values/);
  assert.doesNotMatch(JSON.stringify(requests[1]),/Rejected draft/);
});

test('restricted retries and provider refusals cannot become generated briefs',async t=>{
  const axios=require('axios');
  const {scheduledSummary}=require('../../src/runtime/brain/agency-summary');
  const section={type:'wiki',title:'Brief',text:'Approved.',at:Date.now()};
  let refusal=false;
  const post=t.mock.method(axios,'post',async()=>({data:{stop_reason:refusal?'refusal':'end_turn',
    content:[{type:'text',text:JSON.stringify({text:'private financial value',refs:[1],facts:[{ref:1,text:'private financial value',quote:'Approved.'}]})}]}}));
  const issues=[];
  assert.equal(await scheduledSummary('Agency',[section],s=>s.includes('financial'),undefined,issues),null);
  assert.deepEqual(issues,['restricted_text','restricted_text']);
  refusal=true;
  const refused=[];
  assert.equal(await scheduledSummary('Agency',[section],()=>false,undefined,refused),null);
  assert.deepEqual(refused,['provider_refusal']);
  assert.equal(post.mock.callCount(),3);
});

test('a scheduled brief cannot rank deadlines from a sample of recently edited tasks',async t=>{
  const {scheduledSummary}=require('../../src/runtime/brain/agency-summary');
  const {ranksDeadline}=require('../../src/runtime/brain/agency-summary');
  assert.ok(ranksDeadline('The nearest dated task is a PM review.'));
  assert.ok(ranksDeadline('Connector authentication is the first milestone.'));
  const answers=['Review is due Dec 31. The closest concrete deadline is connector auth on Jan 4.',
    'Review is due Dec 31 and connector auth is due Jan 4.'];
  t.mock.method(require('axios'),'post',async()=>({data:{content:[{type:'text',text:JSON.stringify({text:answers[0],refs:[1],facts:[{text:answers.shift(),ref:1,quote:'Review due Dec 31. Auth due Jan 4.'}]})}]}}));
  const issues=[];
  const result=await scheduledSummary('Agency',[{type:'teamwork',title:'Project',text:'Review due Dec 31. Auth due Jan 4.',at:Date.now()}],()=>false,undefined,issues);
  assert.deepEqual(issues,['unsupported_deadline_rank']);
  assert.equal(result.text,'Review is due Dec 31 and connector auth is due Jan 4.');
});

test('scheduled snapshots omit workload totals inferred from sampled rows',()=>{
  const {claimsSampleTotal}=require('../../src/runtime/brain/agency-summary');
  assert.ok(claimsSampleTotal('There are six tasks assigned to Alex.'));
  assert.ok(claimsSampleTotal('The client has two active work streams.'));
  assert.equal(claimsSampleTotal('The Phase 2 project has a connector task due January 4.'),false);
});

test('a repair sentence requires a quote from its own cited record',async t=>{
  const {scheduledSummary}=require('../../src/runtime/brain/agency-summary');
  const docs=['Work approved.','Review pending.'].map(text=>({type:'wiki',title:'Work',text,at:0}));
  t.mock.method(require('axios'),'post',async()=>({data:{content:[{type:'text',text:JSON.stringify({
    text:'',refs:[],facts:[{text:'Work approved.',ref:2,quote:'Work approved.'},{text:'Review pending.',ref:1,quote:'Review pending.'}]
  })}]}}));
  const issues=[];
  assert.equal(await scheduledSummary('Agency',docs,()=>false,undefined,issues),null);
  assert.deepEqual(issues,['empty_text','invalid_citations']);
});
