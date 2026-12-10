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
