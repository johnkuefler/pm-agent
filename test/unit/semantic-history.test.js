'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {agencyHistory,meetingText}=require('../../src/runtime/brain/agency-history');
const {agencyDelivery}=require('../../src/runtime/brain/agency-delivery');
const {accountKey}=require('../../src/runtime/brain/agency-access');
const {keyFor}=require('../../src/runtime/collaboration-store');
const {digest}=require('../../src/surfaces/meeting/assistance-context');

const question='Which finish did we decide on for the bowls?';
const financial=text=>text.includes('restricted');
const line='Mia: We chose the satin glaze.';
function fixture(){
  const meetings=['last','recent','middle','older','first'].map(id=>({id}));
  const links=new Map(['a','b'].map(id=>[accountKey(id),{user:id}]));
  const calls=new Map(),requests=[],reads=[];
  function add(id,extra={}){
    const transcript=id==='first' ? [{text:'restricted'}, {text:'Use gold.',is_assistant:true},
      {text:'Use orange.',is_bot:true},{text:'Use yellow.',participant_id:2147483647},
      {speaker:'Mia',text:'We chose the satin glaze.'},...Array(45).fill({text:'Other details.'})] : [{text:'Other details.'}];
    calls.set(id,{attendance:{id,verified:true,signedInOnly:true,refreshAfter:Infinity,accounts:['a','b'],...extra},
      row:{bot_id:id},doc:{bot_id:id,ended:'2026-12-01',transcript}});
  }
  meetings.forEach(({id})=>add(id));
  const hits=[{id:'first',version:digest(calls.get('first').doc.transcript),start:0,end:line.length}];
  const semantic={meetings:async(ids,q)=>{requests.push({ids,q});return hits;}};
  const store={scan:async()=>[...calls.values()].map(c=>({value:c.attendance})),
    read:async key=>[...calls.values()].find(c=>keyFor('attendance',c.attendance.id)===key)?.attendance};
  const db={getState:async key=>calls.get(key.split(':')[1]).row,
    getTranscript:async id=>{reads.push(id);return calls.get(id).doc;}};
  const history=agencyHistory({store,db,financial,semantic,directory:{resolve:async()=>links}});
  const pages=(signal,options={question})=>history.pages(meetings,['a','b'],signal,3,options);
  return {meetings,calls,links,requests,reads,hits,semantic,history,pages,add};
}

test('search uses fresh signed-in shared attendance before limiting calls and opens the matched human passage',async()=>{
  const f=fixture();
  for(const [id,extra] of Object.entries({absent:{accounts:['a']},expired:{refreshAfter:0},
    guest:{signedInOnly:false},pending:{verified:false}})){
    f.add(id,extra);f.meetings.push({id});f.hits.unshift({...f.hits[0],id});
  }
  assert.equal(meetingText(f.calls.get('first').doc.transcript,financial).split('\n')[0],line);
  const pages=await f.pages();
  assert.deepEqual(f.requests,[{ids:['last','recent','middle','older','first'],q:question}]);
  assert.deepEqual(f.reads,['first','last','recent']);
  assert.equal(pages[0].text,line);
  assert.equal(pages[0].revision,f.hits.at(-1).version);
  assert.equal(pages.length,3);
});

test('unlinked users and restricted requests never reach semantic search',async()=>{
  const f=fixture();
  await f.pages(undefined,{question:'restricted'});
  await f.pages(undefined,{prep:true,question});
  f.links.delete(accountKey('b'));
  assert.deepEqual(await f.pages(),[]);
  assert.deepEqual(f.requests,[]);
});

test('stale offsets, a changed transcript, deletion and a lost attendee grant cannot supply a match',async()=>{
  for(const edit of [f=>{f.hits[0].start=-1;},f=>{f.hits[0].end=99999;},
    f=>{f.calls.get('first').doc.transcript.push({text:'Correction.'});},
    f=>{f.calls.get('first').row.deleted=true;},
    f=>{f.semantic.meetings=async()=>{f.calls.get('first').attendance.accounts=['a'];return f.hits;};}]) {
    const f=fixture();edit(f);
    assert.deepEqual((await f.pages()).map(p=>p.key),['last','recent','middle']);
  }
});

test('provider outages retain chronological history but cancelled requests stop',async()=>{
  const f=fixture();
  f.semantic.meetings=async()=>{throw Error('unavailable');};
  assert.deepEqual((await f.pages()).map(p=>p.key),['last','recent','middle']);
  await assert.rejects(f.pages(AbortSignal.abort()),{name:'AbortError'});
});

test('Slack answers from the matched historical source and revalidates after synthesis',async()=>{
  for(const change of ['none','revision','deleted','revoked']){
    const f=fixture();
    const delivery=agencyDelivery({financial,history:f.history,briefs:{meetingList:async()=>f.meetings},
      synthesize:async(_name,sections)=>{
        assert.equal(sections[0].text,line);
        const call=f.calls.get('first');
        if(change==='revision')call.doc.transcript.push({text:'Changed.'});
        if(change==='deleted')call.row.deleted=true;
        if(change==='revoked')f.links.delete(accountKey('b'));
        return {text:'The satin glaze.',refs:[0]};
      }});
    const result=await delivery.respond(question,{id:'meetings',name:'My meetings'},async()=>({staff:true,users:['a','b']}),null,null,{route:'history'});
    assert.equal(f.requests[0].q,question);
    if(change==='none')assert.equal(result.sources[0].documentId,'first');
    else {assert.deepEqual(result.sources,[]);assert.doesNotMatch(result.text,/satin/);}
  }
});

test('identity changes while ranking stop the transcript read',async()=>{
  const f=fixture();
  f.semantic.meetings=async()=>{f.links.delete(accountKey('b'));return f.hits;};
  assert.deepEqual(await f.pages(),[]);
  assert.deepEqual(f.reads,[]);
});

test('Zoom ranks only room-granted meetings and withholds the result when a listener is unknown',async()=>{
  for(const unknown of ['before','after','never']) {
    const f=fixture();
    const scope={resources:['project','history'],catalog:{project:{type:'teamwork',projectId:'7'},history:{type:'meeting',botId:'first'}}};
    const delivery=agencyDelivery({financial,history:f.history,briefs:{read:async()=>({meetings:f.meetings,sections:[{type:'teamwork',key:'7'}]})},
      synthesize:async(_name,sections)=>{
        assert.deepEqual(sections.map(s=>s.key),['first']);
        return {text:'The satin glaze.',refs:[0]};
      }});
    let before=true;
    const audience=async()=>{
      const users=unknown===(before?'before':'after')?[]:['a','b'];
      before=false;
      return {staff:false,users,scope};
    };
    const result=await delivery.respond(question,{id:'clay',name:'Clay'},audience,null,null,{route:'history'});
    assert.deepEqual(f.requests,unknown==='before'?[]:[{ids:['first'],q:question}]);
    if(unknown==='never')assert.equal(result.sources[0].documentId,'first');
    else {assert.deepEqual(result.sources,[]);assert.doesNotMatch(result.text,/satin/);}
  }
});
