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
