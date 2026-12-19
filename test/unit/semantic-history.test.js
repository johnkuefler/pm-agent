'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {agencyHistory,meetingText,meetingEvidence}=require('../../src/runtime/brain/agency-history');
const {agencyDelivery,briefIntent,historyClient}=require('../../src/runtime/brain/agency-delivery');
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

test('several later calls repeating a question cannot crowd out the original evidence and its follow-up',async()=>{
  const f=fixture();
  for(const m of f.meetings.slice(0,4)){
    const doc=f.calls.get(m.id).doc;
    doc.transcript=[{text:question}];
    f.hits.unshift({id:m.id,version:digest(doc.transcript),start:0,end:question.length});
  }
  const read=priorUrls=>f.history.pages(f.meetings,[],undefined,9,{workspace:true,question,priorUrls});
  const pages=await read([]);
  const original=pages.find(p=>p.key==='first');
  assert.match(original.text,/satin glaze/);
  assert.equal((await read([original.url]))[0].key,'first');
  f.calls.get('first').row.deleted=true;
  assert.ok(!(await read([original.url])).some(p=>p.key==='first'));
});
test('a dated visual readback uses a single verified observation and rejects ambiguous or revised material',async()=>{
  const f=fixture();
  const call=f.calls.get('first');
  call.doc.transcript=[{text:'The screen said River Road 100 applicants.'}];
  const slide=text=>({timestamp:'2026-12-01T13:00:00Z',text});
  call.row.screen_notes=[slide('River Road  47 applicants'),slide('restricted'),slide('Other slide')];
  call.doc.ended='2026-12-01T13:03:00Z';
  const q='What was on the River Road slide?';
  let valid=true;
  const service=agencyDelivery({financial,briefs:{meetingList:async()=>[{id:'first',date:call.doc.ended}]},
    history:{pages:f.history.pages,allowed:async()=>valid},synthesize:async()=>({text:'Reviewed',refs:[0]})});
  const read=async(label='River Road',callDate='2026-12-01')=>{
    const ev=meetingEvidence(call.doc.transcript,call.row,financial);
    f.hits[0]={id:'first',version:ev.revision,start:ev.screenStart,end:ev.content.length};
    return service.respond(q,{id:'meetings',name:'My meetings'},()=>({scope:{workspace:true,revision:'A'},users:[]}),
      undefined,undefined,{route:'history',spoken:true,readback:label,callDate});
  };
  const result=await read();
  assert.equal(result.timing.readback,true);
  assert.match(result.text,/47 applicants/);
  assert.equal(result.sources[0].documentId,'first');
  assert.equal((await read('River Roads')).text,'Reviewed');
  assert.equal((await read('River Road',null)).text,'Reviewed');
  assert.equal((await read('restricted')).text,'Reviewed');
  call.row.screen_notes.push(slide('River Road 27 applicants'));
  assert.equal((await read()).text,'Reviewed');
  call.row.screen_notes.pop();
  valid=false;
  assert.deepEqual((await read()).sources,[]);
});

test('workspace searches can find earlier speech and screen notes without guessing attendee identity',async()=>{
  const f=fixture();
  f.links.clear();
  const call=f.calls.get('first');
  call.attendance.verified=false;
  call.row.screen_notes=[{timestamp:'2026-12-01T01:00:00Z',text:'Willow Bay: 37 registrations'}];
  const ev=meetingEvidence(call.doc.transcript,call.row,financial);
  f.hits[0]={id:'first',version:ev.revision,start:ev.screenStart,end:ev.content.length};
  const pages=await f.history.pages(f.meetings,[],undefined,3,{question,workspace:true});
  assert.equal(pages[0].key,'first');
  assert.match(pages[0].text,/37 registrations/);
  assert.equal(pages[0].attendanceVerified,undefined);
  assert.equal(await f.history.allowed('first',[],undefined,pages[0].revision,true),true);
  call.row.screen_notes[0].text='Newer observation';
  assert.equal(await f.history.allowed('first',[],undefined,pages[0].revision,true),false);
  call.row.deleted=true;
  assert.equal(await f.history.allowed('first',[],undefined,undefined,true),false);
  assert.deepEqual(await f.pages(),[]);
});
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

test('Central calendar day constrains ranking and citations before and after daylight saving',async()=>{
  for(const [date,stamp] of [['2026-12-17','2026-12-18T05:59:59Z'],['2026-07-01','2026-07-02T04:59:59Z']]){
    const f=fixture();
    const m=f.meetings.find(x=>x.id==='first');
    m.date=f.calls.get('first').doc.ended=stamp;
    f.meetings[0].date=new Date(Date.parse(stamp)+1000).toISOString();
    const intent=briefIntent({route:'followup'},{route:'history',callDate:date});
    assert.equal(historyClient(intent).id,'meetings');
    assert.equal(intent.callDate,date);
    assert.equal(briefIntent({route:'history',focus:'last'},intent).callDate,date);
    assert.equal(briefIntent({route:'history',focus:'current'},intent).callDate,undefined);
    const pages=await f.pages(null,{question,callDate:intent.callDate});
    assert.deepEqual(f.requests,[{ids:['first'],q:question}]);
    assert.deepEqual(pages.map(p=>p.meetingDay),[date]);
    assert.deepEqual(await f.pages(null,{question,callDate:'2020-05-01'}),[]);
    assert.deepEqual(f.reads,['first']);
  }
});

test('last call excludes semantically similar older calls and assistant-generated summaries',async()=>{
  const f=fixture();
  f.calls.get('last').row.notes={status:'ready',result:{summary:'A different decision'}};
  const intent=briefIntent({route:'history',detail:'ordinary',callDate:'latest'});
  assert.equal(historyClient(intent).id,'meetings');
  const pages=await f.pages(null,{question,callDate:intent.callDate});
  assert.deepEqual(f.requests,[{ids:['last'],q:question}]);
  assert.deepEqual(pages.map(p=>p.text),['Other details.']);
  assert.deepEqual(f.reads,['last']);
  f.calls.get('last').attendance.accounts=['a'];
  assert.deepEqual((await f.pages(null,{question,callDate:'latest'})).map(p=>p.key),['recent']);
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

const slide=text=>({timestamp:'2026-12-18T14:04:05Z',text});
test('authorized visual matches cite the display, never become speech or preparation and recheck on delivery',async()=>{
  const f=fixture(),call=f.calls.get('first');
  call.row.screen_notes=[slide('Oak Trail Draft'),slide('Oak Trail Ready for review'),slide('restricted'),
    slide('private@example.invalid'),slide('https://example.org'),{text:'no time'}];
  const e=meetingEvidence(call.doc.transcript,call.row,financial);
  assert.doesNotMatch(e.content,/restricted|example|no time|Use gold/);
  f.hits[0]={id:'first',version:e.revision,start:e.screenStart,end:e.content.length};
  const [page]=await f.pages();
  assert.match(page.text,/Shared screen observation: 8:04:05 AM Central: Oak Trail Draft\n8:04:05 AM Central: Oak Trail Ready for review/);
  for(const opts of [{},{prep:true}]) {
    const [other]=await f.history.pages([{id:'first'}],['a'],null,1,opts);
    assert.doesNotMatch(other.text,/Oak Trail/);
  }
  assert.ok(await f.history.allowed('first',['a','b'],null,page.revision));
  assert.equal(await f.history.allowed('first',['a','absent'],null,page.revision),false);
  call.row.screen_notes[1]=slide('Correction');
  assert.equal(await f.history.allowed('first',['a','b'],null,page.revision),false);
  assert.ok(!(await f.pages()).some(p=>p.key==='first'));
});
test('fresh screens can answer before sync in a DM or a fully verified room, never for a new listener',async()=>{
  for(const mode of ['dm','zoom','changed','channel','edited']){
    const f=fixture(),call=f.calls.get('last');
    call.row.screen_notes=[slide('Visitor count: Cedar Grove 420')];
    f.hits.length=0;
    const delivery=agencyDelivery({history:f.history,financial,briefs:{meetingList:async()=>f.meetings},
      synthesize:async(_,pages)=>{
        assert.match(pages[0].text,/Shared screen observations: .*Cedar Grove 420/);
        if(mode==='edited')call.row.screen_notes=[];
        return {text:'The chart showed 420.',refs:[0]};
      }});
    const intent=briefIntent({route:'followup',detail:'ordinary'},{route:'history',detail:'personal_history'});
    const client=historyClient(intent,'My meetings');
    let first=true;
    const reply=await delivery.respond('And Cedar Grove?',client,async()=>{
      const users=mode==='dm'?['a']:mode==='changed'&&!first?['a','b','c']:['a','b'];
      first=false;
      return {staff:true,users,channel:mode==='channel'};
    },null,{question:'What did the chart in our last call show?'},{...intent,spoken:mode!=='dm'});
    if(['dm','zoom'].includes(mode)){
      assert.match(reply.text,/420/);
      assert.match(f.requests[0].q,/Cedar Grove.*\n.*chart/);
    }else assert.doesNotMatch(reply.text,/420/);
  }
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
