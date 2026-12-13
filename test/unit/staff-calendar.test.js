'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { calendarAuth, digest, scopes } = require('../../src/integrations/requester-calendar-auth');
const { staffCalendar } = require('../../src/integrations/staff-calendar');
const { createStaffScheduling } = require('../../src/surfaces/slack/staff-calendar');

function memory() {
  const rows = new Map();
  return { read: async k => rows.get(k), update: async (k, fn) => {
    const value = fn(rows.get(k));
    if (value) { value.version = (rows.get(k)?.version || 0) + 1; rows.set(k, value); }
    return { value: rows.get(k), changed: Boolean(value) };
  } };
}

test('Google consent binds the verified Google email to one verified Slack actor, consumes state and handles revocation', async () => {
  let email = 'other@example.com', revoked = false;
  const auth = calendarAuth({ store: memory(), redirect: () => 'https://example.com/callback',
    env: { NORA_API_KEY: 'fixture', GOOGLE_OAUTH_CLIENT_ID: 'fixture' }, http: {
      post: async (_, params) => {
        if (revoked) throw Object.assign(new Error(), { response:{ data:{error:'invalid_grant'} } });
        assert.ok(params.get('code_verifier') || params.get('refresh_token'));
        return { data:{ access_token:'access', scope:scopes.join(' '), refresh_token:'refresh' } };
      }, get: async () => ({data:{ verified_email:true, email }}),
    } });
  const hash = digest('user@example.com');
  const start = async () => new URL(await auth.start('T/U',hash)).searchParams.get('state');
  const callback = async state => {
    const res = { code:200, set(){return this;}, type(){return this;}, status(n){this.code=n;return this;}, send(){return this.code;} };
    return auth.callback({query:{ state, code:'test' }},res);
  };
  const wrong = await start();
  assert.equal(await callback(wrong),403);
  assert.equal(await auth.token('T/U',hash),null);
  email = 'user@example.com';
  assert.equal(await callback(wrong),400);
  assert.equal(await callback(await start()),200);
  assert.equal(await auth.token('T/U',hash),'access');
  assert.equal(await auth.token('T/other',hash),null);
  revoked = true;
  assert.equal(await auth.token('T/U',hash),null);
});

const start = '2026-12-10T13:00:00-06:00', end = '2026-12-10T13:30:00-06:00';
test('personal Google operations use the primary calendar, check availability, verify writes and refuse stale or guest-owned edits', async () => {
  let event, blocked = false, conflict = false;
  const http = { request: async ({method,url,params,data,headers}) => {
    assert.equal(headers.Authorization,'Bearer personal');
    if (url.endsWith('freeBusy')) return {data:{calendars:{primary:{busy:conflict ? [{start,end}] : []},
      'guest@example.com':blocked ? {errors:[{reason:'notFound'}]} : {busy:[]}}}};
    assert.match(url,/\/calendars\/primary\/events/);
    if (method === 'post') event = {...data,status:'confirmed',organizer:{self:true},etag:'v1'};
    if (method === 'get' && params) return {data:{items:[event]}};
    if (['patch','delete'].includes(method)) {
      assert.equal(headers['If-Match'],event.etag);
      assert.equal(params.sendUpdates,'all');
      event = {...event,...data,etag:'v2',status:method==='delete'?'cancelled':'confirmed'};
    }
    return {data:event};
  } };
  const api = staffCalendar({token:'personal',interactionRef:'one',http});
  const booking = await api.proposal('book',{start,end,summary:'Calendar smoke check',attendee_emails:['guest@example.com']});
  blocked = true;
  await assert.rejects(api.commit(booking),/availability/);
  blocked = false; conflict = true;
  await assert.rejects(api.commit(booking),/busy/);
  conflict = false;
  const created = await api.commit(booking);
  const list = await api.listTool.execute({calendar_id:'another@example.com',time_min:start,time_max:end});
  assert.deepEqual(list.events.map(e=>e.id),[created.id]);
  const move = await api.proposal('move',{event_id:created.id,start:'2026-12-11T13:00:00-06:00',end:'2026-12-11T13:30:00-06:00'});
  event.etag = 'changed';
  await assert.rejects(api.commit(move),/changed/);
  event.etag = 'v1';
  await api.commit(move);
  event.organizer.self = false;
  await assert.rejects(api.proposal('cancel',{event_id:event.id}),/organize/);
  event.organizer.self = true;
  await api.commit(await api.proposal('cancel',{event_id:event.id}));
  assert.equal(event.status,'cancelled');
});

test('second requester moves their event only into newly free time and cannot edit the first calendar', async () => {
  const eventFor = owner => ({id:'sync', summary:owner+' sync', organizer:{self:true}, etag:'v1',
    start:{dateTime:start}, end:{dateTime:end}, attendees:[{email:'guest@example.com'}]});
  const events = {first:eventFor('first'), second:eventFor('second')};
  const windows = [], edits = [];
  let guestBusy = true;
  const http = {request:async ({method,url,headers,data}) => {
    const owner = headers.Authorization.split(' ')[1];
    if (url.endsWith('/freeBusy')) {
      windows.push([data.timeMin,data.timeMax]);
      assert.deepEqual(data.items.map(row=>row.id),['primary','guest@example.com']);
      return {data:{calendars:{primary:{busy:[]},'guest@example.com':{
        busy:guestBusy ? [{start:data.timeMin,end:data.timeMax}] : []}}}};
    }
    assert.match(url,/\/primary\/events\/sync$/);
    if (method === 'patch') {
      assert.equal(headers['If-Match'],events[owner].etag);
      edits.push(owner);
      Object.assign(events[owner],data,{etag:'v2'});
    }
    return {data:structuredClone(events[owner])};
  }};
  const api = staffCalendar({token:'second',interactionRef:'separate-dm',http});
  const move = await api.proposal('move',{event_id:'sync',start:'2026-12-10T13:15:00-06:00',end:'2026-12-10T13:45:00-06:00'});
  await assert.rejects(api.commit(move),/busy/);
  assert.deepEqual(edits,[]);
  guestBusy = false;
  await api.commit(move);
  assert.deepEqual(edits,['second']);
  assert.equal(events.first.start.dateTime,start);
  assert.equal(events.second.start.dateTime,move.start);
  assert.equal(windows.length,2);
  for (const [from,to] of windows) {
    assert.equal(Date.parse(from),Date.parse(end));
    assert.equal(Date.parse(to),Date.parse(move.end));
  }
});

// Natural-language routing cases run in the provider evaluation.
const appraised=require('../helpers/appraised');
test('Slack examples route, a private proposal needs the same requester, and repeats cannot write twice', async () => {

  let commits = 0;
  const api = { listTool: { definition:{name:'calendar_list_events'},execute:async()=>({events:[{id:'event'}]}) },
    busyTool:{definition:{name:'calendar_get_free_busy',input_schema:{properties:{}}}}, proposal:async()=>({action:'cancel',description:'Cancel “Fixture”',interactionRef:'one'}),
    commit:async()=>{ commits++;return {}; } };
  const feature = createStaffScheduling({store:memory(), access:{calendarAttendee:async u=>u==='guest'?null:u},
    serialize:(_,fn)=>fn(), financial:()=>false, financialApproved:()=>false, model:()=>'', actorFor:e=>'T/'+e.user,
    calendar:()=>api, auth:{token:async()=>'personal'}, loop:async(_,__,tools)=>{
      await tools.calendar_list_events({});
      await tools.calendar_propose({action:'cancel',event_id:'event'});
      return {response:{data:{content:[]}}};
    }});
  let tick = 0;
  const msg = async (text,user='A',type='im',route='calendar_edit',detail) =>
    feature.handle(await appraised({text,user,channel:'D',channel_type:type,type:'message',ts:String(++tick)},route,detail),{});
  assert.equal(await msg('what’s on my calendar?','A','mpim'),null);
  assert.match(await msg('what’s on my calendar?','guest'),/verify/);
  assert.match(await msg('cancel our meeting'),/Reply.*confirm/);
  assert.match(await msg('Same time every other week','A','im','followup','series'),/one occurrence/);
  assert.equal(await msg('yes','A','im','followup'),null);
  assert.equal(commits,0);
  assert.match(await msg('Book a QA sync every other Friday at noon','A','im','calendar_book','series'),/whole series/);
  assert.match(await msg('cancel our meeting'),/Reply.*confirm/);
  assert.equal(await msg('actually move the Teamwork task to Monday','A','im','task_work'),null);
  assert.equal(await msg('yes','A','im','followup'),null);
  assert.equal(commits,0);
  assert.match(await msg('cancel our meeting'),/Reply.*confirm/);
  assert.equal(await msg('yes','B','im','followup'),null);
  assert.equal(commits,0);
  assert.match(await msg('yes','A','im','followup'),/Canceled/);
  assert.equal(commits,1);
});


test('holding the offered slot can prepare a booking even when part of the search window is occupied', async () => {
  const start = '2099-01-05T16:00:00Z', middle = '2099-01-05T16:30:00Z', end = '2099-01-05T17:00:00Z';
  const busy = {time_min:start, time_max:end, calendars:{primary:{errors:[], busy:[{start,end:middle}]}}};
  let proposed = 0;
  const api = {listTool:{definition:{name:'calendar_list_events'}},
    busyTool:{definition:{name:'calendar_get_free_busy',input_schema:{properties:{}}},execute:async()=>busy},
    proposal:async(action,input)=>{ proposed++; assert.equal(Date.parse(input.start),Date.parse(middle));
      return {action,description:'Book “QA sync”'}; },commit:assert.fail};
  const service = createStaffScheduling({store:memory(), access:{calendarAttendee:async u=>u}, serialize:(_,fn)=>fn(),
    financial:()=>false,financialApproved:()=>false,model:()=>'',actorFor:e=>'T/'+e.user,auth:{token:async()=>'fixture'},
    calendar:()=>api,loop:async(req,_,tools)=>{
      const result = await tools.calendar_get_free_busy({time_min:start,time_max:end,duration_minutes:15,include_outside_business_hours:true});
      if (req.messages.at(-1).content.includes('hold')) {
        assert.match(req.system,/Previously offered opening/);
        const slot=result.openings[0];
        await tools.calendar_propose({action:'book',start:slot.start,end:slot.end,summary:'QA sync'});
      }
      return {response:{data:{content:[]}}};
    }});
  let ts=0;
  const send=async(text,route='followup')=>service.handle(await appraised({text,type:'message',channel_type:'im',user:'B',channel:'D',ts:String(++ts)},route),{});
  assert.match(await send('Got 15 minutes for me tomorrow morning?','calendar_read'),/15 minutes free/);
  assert.match(await send('Can you hold that slot for a QA sync, just me?','calendar_book'),/Book.*Reply.*confirm/);
  assert.match(await send('Never mind.'),/left the meeting/);
  assert.equal(proposed,1);
});

test('Slack names resolve to staff mailboxes using current verified bindings even when directory surnames differ', async () => {
  const { calendarGuests } = require('../../src/integrations/calendar-guests');
  const person = { id: 23, email: 'member@limelightmarketing.com', inOwnerCompany: true, firstName: 'Sam', lastName: 'Former' };
  const member = { id:'U1', team_id:'T', real_name:'Sam Current', is_email_confirmed:true, updated:10 };
  const binding = { hash:digest(person.email), person:23, updated:10 };
  const find = () => calendarGuests({ query:'Sam Current', team:'T', twGet:async()=>({people:[person]}),
    slack:async()=>({members:[member]}), roster:async()=>({workspace:'T', ids:{U1:binding}}) });
  assert.deepEqual(await find(),[{name:'Sam Current',email:person.email}]);
  member.updated++;
  assert.deepEqual(await find(),[]);
  member.profile = {email:person.email};
  assert.equal((await find()).length,1);
  member.is_restricted = true;
  assert.deepEqual(await find(),[]);
});

test('shared openings intersect both Google busy calendars before formatting in Central time', () => {
  const { calendarOpenings } = require('../../src/integrations/calendar-openings');
  const block = (start,end) => ({ start:'2026-12-10T'+start+'Z', end:'2026-12-10T'+end+'Z' });
  const data = {time_min:'2026-12-10T21:45:00Z', time_max:'2026-12-10T23:00:00Z', calendars:{
    primary:{errors:[],busy:[block('21:45','22:00')]}, guest:{errors:[],busy:[block('22:00','22:30')]}}};
  const {slots} = calendarOpenings(data,{duration_minutes:15},0);
  assert.deepEqual(slots.map(s=>s.start),['2026-12-10T22:30:00.000Z','2026-12-10T22:45:00.000Z']);
  assert.match(slots[0].label,/4:30 PM CST/);
  data.calendars.guest.errors.push({reason:'forbidden'});
  assert.throws(()=>calendarOpenings(data,{},0),/incomplete/);
});

test('a corrected calendar window preserves duration and guests across a busy first result and DST', async () => {
  const {revisedWindow} = require('../../src/integrations/calendar-openings');
  const search = {time_min:'2027-03-12T15:00:00Z',time_max:'2027-03-12T18:00:00Z',
    duration_minutes:15,attendee_emails:['person@example.test']};
  const now = new Date('2027-03-12T16:00:00Z');
  assert.deepEqual(revisedWindow('Actually, I meant Tuesday afternoon', search, now),
    {...search,time_min:'2027-03-16T17:00:00.000Z',time_max:'2027-03-16T22:00:00.000Z'});
  assert.equal(revisedWindow('How about Monday?', search, now).time_min,'2027-03-15T14:00:00.000Z');
  assert.equal(revisedWindow('Actually, move that task to Monday', search, now),null);
  const reads=[];
  const service = createStaffScheduling({store:memory(), access:{calendarAttendee:async u=>u},
    serialize:(_,fn)=>fn(), financial:()=>false, financialApproved:()=>false, model:()=>'', actorFor:e=>'T/'+e.user,
    calendar:()=>({listTool:{definition:{name:'list'}},busyTool:{definition:{name:'busy',input_schema:{properties:{}}},
      execute:async input=>{
        reads.push(input);
        const busy=[{start:input.time_min,end:input.time_max}];
        return {...input,calendars:{primary:{busy,errors:[]},guest:{busy:[],errors:[]}}};
      }}}),
    auth:{token:async()=>'personal'},loop:async(_,__,tools)=>{
      assert.equal(reads.length,0);
      await tools.busy(search);
      return {response:{data:{content:[]}}};
    }});
  const msg=async(text,ts,user='A',route='followup')=>service.handle(await appraised({text,ts,user,type:'message',channel:'D',channel_type:'im'},route),{});
  assert.match(await msg('Find me 15 minutes free Monday morning','1','A','calendar_read'),/15-minute/);
  assert.equal(await msg('Actually I meant Tuesday afternoon','2','B'),null);
  assert.match(await msg('Actually I meant Tuesday afternoon','3'),/15-minute/);
  assert.equal(reads.length,2);
  assert.deepEqual(reads[1].attendee_emails,search.attendee_emails);
  assert.notEqual(reads[1].time_min,search.time_min);
});

test('busy windows must account for every exact guest and the signed-in primary calendar before writing',async()=>{
  const guest='guest@example.test', me='owner@example.test', other='other@example.test';
  let calendars, writes=0;
  const api=staffCalendar({token:'fixture',accountHash:digest(me),interactionRef:'scope',http:{request:async ({url})=>{
    if(!url.endsWith('/freeBusy')){writes++;throw Error('Unexpected write');}
    return {data:{calendars}};
  }}});
  const input={time_min:start,time_max:end,attendee_emails:[guest]};
  const proposal=await api.proposal('book',{start,end,summary:'Review',attendee_emails:[guest]});
  const free={busy:[]};
  for(calendars of [{primary:free,[other]:free},{[guest]:free,[other]:free},
    {primary:free,[guest]:{}},{primary:free,[guest]:{busy:'unknown'}},{primary:free,[guest]:{errors:[{}]}}]){
    await assert.rejects(api.commit(proposal),/availability/);
  }
  assert.equal(writes,0);
  for(calendars of [{primary:free,[guest.toUpperCase()]:free},{[me]:free,[guest]:free}]){
    await api.busyTool.execute(input);
  }
});

test('a proposal distinguishes a Google Meet request and both occurrences of a repeated local hour',async()=>{
  const api=staffCalendar({token:'test'});
  const before='2027-11-07T01:15:00-05:00', after='2027-11-07T01:15:00-06:00';
  const book=await api.proposal('book',{start:before,end:after,summary:'Overnight',add_google_meet:true});
  assert.match(book.description,/Google Meet/);
  assert.match(book.description,/CDT.*CST/);
  assert.doesNotMatch((await api.proposal('book',{summary:'Offline',start,end})).description,/Google Meet/);
});

test('a fully busy personal window stays a personal availability reply',async()=>{
  const calendar=()=>({listTool:{definition:{name:'list'}},busyTool:{definition:{name:'busy',input_schema:{properties:{}}},
    execute:async input=>({...input,calendars:{primary:{busy:[{start:input.time_min,end:input.time_max}],errors:[]}}})},
    proposal:assert.fail,commit:assert.fail});
  const service=createStaffScheduling({store:memory(),access:{calendarAttendee:async u=>u},serialize:(_,fn)=>fn(),
    financial:()=>false,financialApproved:()=>false,model:()=>'',actorFor:e=>'T/'+e.user,
    calendar,auth:{token:async()=>'fixture'},loop:async(_,__,tools)=>{
      await tools.busy({time_min:'2099-01-05T16:00:00Z',time_max:'2099-01-05T17:00:00Z',duration_minutes:15});
      return {response:{data:{content:[]}}};
    }});
  const reply=await service.handle(await appraised({text:'Any room for 15 minutes tomorrow morning?',ts:'1',type:'message',
    user:'U',channel:'D',channel_type:'im'},'calendar_read'),{});
  assert.match(reply,/15-minute opening/);
  assert.doesNotMatch(reply,/shared|confirm|booked/i);
});

test('a date-only correction retains the verified duration without turning a reservation label into a booking',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2027-03-11T16:00:00Z')});
  const requests=[],guest='member@example.test';
  const calendar=()=>({listTool:{definition:{name:'list'}},busyTool:{definition:{name:'busy',input_schema:{properties:{}}},
    execute:async input=>{
      requests.push(input);
      return {...input,calendars:{primary:{busy:[],errors:[]},[guest]:{busy:[],errors:[]}}};
    }},proposal:assert.fail,commit:assert.fail});
  const service=createStaffScheduling({store:memory(),access:{calendarAttendee:async u=>u},serialize:(_,fn)=>fn(),
    financial:()=>false,financialApproved:()=>false,model:()=>'',actorFor:e=>'T/'+e.user,
    calendar,auth:{token:async()=>'fixture'},loop:async(_,__,tools)=>{
      await tools.busy({time_min:'2099-01-05T16:00:00Z',time_max:'2099-01-05T17:00:00Z',
        duration_minutes:15,attendee_emails:[guest],time_zone:'America/Chicago'});
      return {response:{data:{content:[]}}};
    }});
  let ts=0;
  const send=async(text,route)=>service.handle(await appraised({text,ts:String(++ts),type:'message',user:'U',channel:'D',channel_type:'im'},route),{});
  assert.match(await send('Can you find a quarter hour for us?', 'calendar_read'),/15 minutes/);
  const revised=await send('Actually, make it tomorrow morning','calendar_book');
  assert.match(revised,/15.minute/);
  assert.doesNotMatch(revised,/confirm|booked/i);
  assert.match(await send('How about Saturday afternoon?','followup'),/15 minutes.*Sat/);
  assert.equal(requests.length,3);
  assert.deepEqual(requests[2].attendee_emails,[guest]);
});

test('calendar reads and edits retain the original event identity through provider readback',async()=>{
  let event={id:'other',organizer:{self:true},etag:'v1',summary:'Review',start:{dateTime:start},end:{dateTime:end}};
  let writes=0;
  const api=staffCalendar({token:'fixture',http:{request:async({method})=>{
    if(method==='delete'){writes++;event={...event,id:'wrong',status:'cancelled'};}
    return {data:{...event}};
  }}});
  await assert.rejects(api.proposal('cancel',{event_id:'wanted'}));
  event.id='wanted';
  const proposal=await api.proposal('cancel',{event_id:'wanted'});
  event.id='wrong';
  await assert.rejects(api.commit(proposal));
  assert.equal(writes,0);
  event.id='wanted';
  await assert.rejects(api.commit(proposal));
  assert.equal(writes,1);
});

test('Slack confirmations are bound to one delivered proposal across duplicates, retries and other workflows', async()=>{
  const db={listSlackConversationAudit:async()=>audit}, requests=[], store=memory();
  let ts=0, writes=0, audit=[], hash=digest('member@example.test');
  const service=createStaffScheduling({db,store,access:{calendarAttendee:async()=>hash},serialize:(_,fn)=>fn(),
    financial:()=>false,financialApproved:()=>false,model:()=>'',actorFor:e=>'T/'+e.user,auth:{token:async()=>'fixture'},
    calendar:args=>staffCalendar({...args,http:{request:async({url,method,data})=>{
      if(url.endsWith('/freeBusy'))return {data:{calendars:{primary:{busy:[]}}}};
      if(method==='post'){writes++;requests.push({...data,status:'confirmed'});}
      return {data:requests.at(-1)};
    }}}),loop:async(_,__,tools)=>{
      const input={time_min:'2099-01-05T16:00:00Z',time_max:'2099-01-05T16:30:00Z',include_outside_business_hours:true};
      await tools.calendar_get_free_busy(input);
      await tools.calendar_propose({action:'book',start:input.time_min,end:input.time_max,summary:'Review',add_google_meet:true});
      return {response:{data:{content:[]}}};
    }});
  const msg=async(text,route='followup',thread_ts)=>appraised({text,ts:String(++ts),type:'message',user:'U',channel:'D',channel_type:'im',thread_ts},route);
  const book=async()=>service.handle(await msg('Hold half an hour for a review on Meet','calendar_book'),{});
  const answer=async(prior=ts)=>{
    const yes=await msg('yes');
    audit=[{inbound_ts:yes.ts},{inbound_ts:String(prior),handling_status:'delivered',response_slack_timestamps:[String(prior+0.1)]}];
    return yes;
  };
  assert.match(await book(),/Google Meet/);
  assert.equal(await service.handle(await msg('yes','followup','other'),{}),null);
  assert.equal(await service.handle(await answer(),{}),null);
  await book();
  const same=await answer();
  const results=await Promise.all([service.handle(same,{}),service.handle(same,{})]);
  assert.equal(writes,1);
  assert.ok(results.some(text=>/Booked.*not confirmed a Meet link/.test(text)));
  assert.equal(await service.handle(same,{}),'');
  assert.equal(await service.handle(await answer(),{}),null);
  await book();
  hash=digest('replacement@example.test');
  assert.equal(await service.handle(await answer(),{}),null);
  assert.equal(writes,1);
});

test('a revoked financial grant excludes old calendar details from the next model request',async()=>{
  let approved=true,history;
  const service=createStaffScheduling({store:memory(),access:{calendarAttendee:async u=>u},serialize:(_,fn)=>fn(),
    financial:text=>text.includes('PRIVATE'),financialApproved:()=>approved,model:()=>'',actorFor:e=>'T/'+e.user,
    auth:{token:async()=>'fixture'},loop:async req=>{
      history=req.messages;
      return {response:{data:{content:[{type:'text',text:approved?'PRIVATE':'Clear'}]}}};
    }});
  const read=async ts=>service.handle(await appraised({text:'What is next?',ts,type:'message',user:'U',channel:'D',channel_type:'im'},'calendar_read'),{});
  assert.equal(await read('1'),'PRIVATE');
  approved=false;
  assert.equal(await read('2'),'Clear');
  assert.doesNotMatch(JSON.stringify(history),/PRIVATE/);
});

test('moving a normal search to the weekend keeps working hours across subsequent weekday corrections', () => {
  const {calendarOpenings,revisedWindow}=require('../../src/integrations/calendar-openings');
  const now = new Date('2027-03-11T18:00:00Z');
  const friday = {time_min:'2027-03-12T06:00:00Z',time_max:'2027-03-13T05:59:00Z',time_zone:'America/Chicago'};
  const first = opts => calendarOpenings({...opts,calendars:{primary:{busy:[],errors:[]}}},opts,now).slots[0]?.start;
  const saturday = revisedWindow('Saturday', friday, now);
  const monday = revisedWindow('Monday', saturday, now);
  assert.equal(first(friday),'2027-03-12T15:00:00.000Z');
  assert.equal(first(saturday),'2027-03-13T15:00:00.000Z');
  assert.equal(first(monday),'2027-03-15T14:00:00.000Z');
  assert.equal(first({...saturday,include_outside_business_hours:true}),'2027-03-13T06:00:00.000Z');
  assert.equal(first({...saturday,include_weekends:false}),undefined);
});

test('bookings and moves cannot confirm extra, missing, or omitted guests', async () => {
  const guest = {email:'guest@example.test'}, extra = {email:'other@example.test'};
  let event, override, edits=0;
  const api=staffCalendar({token:'fixture',http:{request:async({method,url,data})=>{
    if(url.endsWith('freeBusy'))return {data:{calendars:{primary:{busy:[]},[guest.email]:{busy:[]}}}};
    if(['post','patch','delete'].includes(method)){
      edits++;
      event={...event,...data,status:'confirmed',organizer:{self:true},etag:'v1',...override};
    }
    return {data:structuredClone(event)};
  }}});
  const book=async guests=>api.commit(await api.proposal('book',{start,end,summary:'Review',attendee_emails:guests}));
  for(override of [{attendees:[extra]},{attendeesOmitted:true,attendees:[]}])await assert.rejects(book([]),/verify/);
  for(override of [{attendees:[]},{attendees:[guest,extra]},{attendees:[guest],attendeesOmitted:true},
    {attendees:[{...guest,organizer:true}]}])
    await assert.rejects(book([guest.email]),/verify/);
  override={attendees:[{email:'owner@example.test',self:true},{email:'GUEST@example.test'}],attendeesOmitted:false};
  const booked=await book([guest.email]);
  const move=await api.proposal('move',{event_id:booked.id,start,end});
  event.attendeesOmitted=true;
  await assert.rejects(api.commit(move),/changed/);
  event.attendeesOmitted=false;
  event.attendees.push(extra);
  await assert.rejects(api.commit(move),/changed/);
  event.attendees.pop();
  assert.equal(edits,7);
  override={attendees:[guest,extra]};
  await assert.rejects(api.commit(move),/verify/);
});
