'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {voiceLookup}=require('../../src/surfaces/meeting/live-lookup');
const {spokenScope}=require('../../src/surfaces/meeting/spoken-clients');
const {historyDirectory,meetingReaders,directoryKey}=require('../../src/runtime/brain/history-directory');
const {accountKey}=require('../../src/runtime/brain/agency-access');
const {agencyDelivery}=require('../../src/runtime/brain/agency-delivery');

const scope={revision:'r',resources:['oak','guide'],catalog:{
  oak:{type:'teamwork',clientName:'Oak',projectId:3},guide:{type:'confluence'}
}};
test('a grant is not a topic, including when the guest room has just one named client',()=>{
  const ids=options=>spokenScope(scope,options).resources;
  assert.deepEqual(ids({question:'Can you see it now?'}),['guide']);
  assert.deepEqual(ids({question:'How about Oakley?'}),['guide']);
  assert.deepEqual(ids({question:'What is going on with Oak?'}),scope.resources);
  const history=[{sources:[['oak','record']]}];
  assert.deepEqual(ids({question:'What changed?',history,decision:{route:'followup'}}),scope.resources);
  assert.deepEqual(ids({question:'I meant something else',history,decision:{route:'followup',detail:'correction'}}),['guide']);
});

test('a delegated visibility retry uses only the current share, even when the classifier is late',async()=>{
  for(const [view,visibility] of [[undefined,'connecting'],[undefined,'visible'],['Project board','visible']])for(const result of [null,{route:'general',screen:'visible',invited:true}]){
    const events=[],share={view,visibility};
    let calls=0;
    const live=voiceLookup({available:()=>true,scopeNow:()=>scope,screen:()=>share,
      send:event=>events.push(event),resolve:async()=>result,answer:async()=>{calls++;},
      store:{update:async()=>{calls++;}},logger:{}});
    live.hear({type:'session.input_transcript.delta',delta:'Can you see it now?',start_ms:1,end_ms:500});
    await live.delegate({delegation:{target:'client',id:'retry'}});
    assert.equal(calls,0);
    assert.equal(live.waitingForLine(),false);
    assert.match(JSON.stringify(events),view?/Project board/:visibility==='visible'?/live video directly/:/connecting/);
    assert.doesNotMatch(JSON.stringify(events),/Oak/);
  }
});

test('only a complete signed and currently verified audience gets other clients, with a second check before speech',async()=>{
  const current=new Map();
  current.fromAdmission=true;
  const add=id=>current.set(id,{stableId:id,present:true,joinedAt:12,recording:'call'});
  const entries=Object.fromEntries(['u','v'].map(id=>[accountKey(id),{user:id,hash:id,person:id}]));
  let verified=true;
  const directory=historyDirectory({workspace:()=>'team',store:{scan:async()=>[],read:async key=>
    key===directoryKey?{team:'team',entries}:null},access:{verifiedStaff:async ids=>
      verified?ids.map(id=>({hash:id,person:{id}})):null}});
  const audience=()=>meetingReaders({roster:()=>current,scopeNow:()=>scope,team:'team',directory});
  assert.equal((await audience()).staff,false);
  add('u');add('v');
  assert.deepEqual((await audience()).users,['u','v']);
  for(const key of ['joinedAt','stableId','recording']){
    current.get('u')[key]=null;
    assert.equal((await audience()).staff,false);
    add('u');
  }
  current.uncertain=true;
  assert.equal((await audience()).staff,false);
  current.uncertain=false;
  const client={id:'b',name:'Birch'};
  let revoke=false;
  const delivery=agencyDelivery({financial:()=>false,briefs:{read:async()=>({sections:[
    {type:'wiki',key:'birch',text:'Review copy',title:'Review',url:'https://example.org'},
    {type:'teamwork',key:'2',text:'Different source'}]})},
    synthesize:async(_,pages)=>{
      assert.deepEqual(pages.map(p=>p.key),['birch']);
      if(revoke)verified=false;
      return {text:'Review copy',refs:[0]};
    }});
  const ask=()=>delivery.respond('What does the wiki say?',client,audience,undefined,null,{spoken:true,requested:['wiki']});
  assert.equal((await ask()).sources.length,1);
  add('guest');
  assert.equal((await ask()).sources.length,0);
  current.delete('guest');
  revoke=true;
  assert.equal((await ask()).sources.length,0);
});
