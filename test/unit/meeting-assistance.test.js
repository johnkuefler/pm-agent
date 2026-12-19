'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { eventMetadata, selectProjects, meetingTerms, internalMeeting, priorMatch,
  createContextCollector } = require('../../src/surfaces/meeting/assistance-context');
const { validateNotes, transcriptChunks } = require('../../src/surfaces/meeting/assistance-model');
const { createMeetingAssistance } = require('../../src/surfaces/meeting/assistance-runtime');
const { contextChunks } = require('../../src/surfaces/meeting/gpt-live-relay');

const at = new Date('2026-09-14T15:00:00Z').getTime();
const ev = { id: 'ev-1', start_time: new Date(at + 10 * 60000).toISOString(),
  end_time: new Date(at + 40 * 60000).toISOString(), meeting_url: 'https://zoom.us/j/123',
  raw: { summary: 'KCBR Weekly', recurringEventId: 'series-1', attendees: [
    { email: 'nora@agency.test' }, { email: 'john@agency.test' },
  ] } };

test('calendar metadata supports ordinary invites and rejects declined/cancelled attendance', () => {
  const meta = eventMetadata(ev, 'nora@agency.test');
  assert.equal(meta.invited, true);
  assert.equal(meta.series_id, 'series-1');
  assert.deepEqual(meetingTerms(meta, 'nora@agency.test'), ['kcbr']);
  assert.equal(internalMeeting(meta, 'nora@agency.test'), true);
  assert.equal(eventMetadata({ ...ev, is_deleted: true }, 'nora@agency.test').cancelled, true);
  assert.equal(eventMetadata({ ...ev, raw: { ...ev.raw, attendees: [
    { email: 'nora@agency.test', responseStatus: 'declined' },
  ] } }, 'nora@agency.test').invited, false);
  assert.equal(internalMeeting({ attendees: [] }, 'nora@agency.test'), false);
  assert.equal(internalMeeting({ attendees: [{ email: 'customer@kcbr.com' }] }, 'nora@agency.test'), false);
});

test('ambiguous project matches do not choose a client; attendee domains can resolve generic titles', () => {
  const one = { id: 1, name: 'KCBR website', company: 'KCBR' };
  assert.deepEqual(selectProjects([one], ['kcbr']), [one]);
  assert.deepEqual(selectProjects([one, { id: 2, name: 'KCBR research', company: 'Other client' }], ['kcbr']), [one]);
  assert.deepEqual(selectProjects([one, { id: 2, name: 'KCBR research', company: 'KCBR group' }], ['kcbr']), []);
  assert.deepEqual(meetingTerms({ title: 'Weekly sync', attendees: [{ email: 'am@kcbr.com' }] }, 'nora@agency.test'), ['kcbr']);
  const website = { id: 3, name: 'CCKC - Website Rebuild', company: 'Catholic Charities' };
  assert.deepEqual(selectProjects([website,
    { id: 4, name: 'CCKC - Client Journey', company: 'Catholic Charities' },
    { id: 5, name: 'Opportunity - CCKC Hosting & Web Support', company: 'LimeLight' },
  ], ['cckc'], 'INT: CCKC Web Status Meeting'), [website]);
});

test('series history is usable only for the same attendee audience', () => {
  const meta = eventMetadata(ev, 'nora@agency.test');
  const previous = { meta: { ...meta, event_id: 'previous' } };
  assert.equal(priorMatch(meta, previous), true);
  assert.equal(priorMatch(meta, { meta: { ...previous.meta, attendees: [{ email: 'other@agency.test' }] } }), false);
});

test('external audiences do not receive internal Slack and private lookups never run for unknown audiences', async () => {
  let reads = 0;
  const collector = createContextCollector({ teamworkTools: () => [],
    get: async () => { reads++; throw new Error('must not read Slack'); },
    slackToken: () => 'token', ownEmail: () => 'nora@agency.test', financialContent: () => false });
  await collector.collect({ title: 'KCBR', attendees: [{ email: 'customer@kcbr.com' }] }, {});
  const unknown = await collector.collect({ title: 'KCBR', attendees: [] }, {});
  assert.equal(reads, 0);
  assert.match(unknown.gaps[0], /attendees could not be resolved/);
});

test('todo evidence is checked against the actual transcript and missing owners/dates remain unknown', () => {
  const transcript = [{ speaker: 'John', text: 'Santi will do the migration by Friday.' }];
  const valid = { text: 'Migrate', owner: 'Santi', due_text: 'Friday', source_index: 0,
    quote: transcript[0].text };
  const notes = validateNotes({ summary: 'Discussed migration', todos: [valid,
    { ...valid, quote: 'Invented quote' }, { ...valid, source_index: 99 },
    { ...valid, owner: 'Alex', due_text: 'Monday' }] }, transcript);
  assert.equal(notes.todos.length, 1);
  assert.equal(notes.todos[0].owner, 'Santi');
  const unsupported = validateNotes({summary:'',todos:[{...valid,owner:'Alex',due_text:'Monday'}]},transcript).todos[0];
  assert.equal(unsupported.owner,null);
  assert.equal(unsupported.due_text,null);
});

test('transcript segments retain original evidence indexes and voice appends preserve Unicode', () => {
  const transcript = Array.from({ length: 10 }, (_, n) => ({ speaker: 'A', text: String(n).repeat(100) }));
  const chunks = transcriptChunks(transcript, 300);
  assert.ok(chunks.length > 1);
  assert.deepEqual(chunks.flat().map(item => item.index), transcript.map((_, i) => i));
  const text = '😀中文 hello '.repeat(200);
  assert.equal(contextChunks(text).join(''), text);
  assert.ok(contextChunks(text).every(chunk => Buffer.byteLength(chunk) <= 400));
});

async function fixture(t, overrides = {}) {
  const priorKey = process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY = 'test-only';
  t.after(() => { if (priorKey === undefined) delete process.env.ANTHROPIC_API_KEY; else process.env.ANTHROPIC_API_KEY = priorKey; });
  const saved = new Map();
  const docs = new Map();
  const published = [];
  let count = 0, time = at;
  const db = { DB_SCHEMA: 'test', q: async () => ({ rows: [...saved.values()].map(value => ({ value: structuredClone(value) })) }),
    getState: async key => structuredClone(saved.get(key) || null),
    setState: async (key, value) => saved.set(key, structuredClone(value)) };
  const deps = { db, databaseReady: () => true, directory: '.', writeThrough: (_key, fn) => fn(),
    get: async () => { throw new Error('unexpected provider read'); }, post: async () => {},
    calendarState: () => ({ google_email: 'nora@agency.test' }), recallBase: () => 'https://example.test',
    getTranscript: async id => structuredClone(docs.get(id) || null), teamworkTools: () => [], financialContent: () => false,
    beginBackground: () => ({ allowed: true, signal: new AbortController().signal, release() {} }),
    publishContext: (id, brief) => published.push({ id, brief }), now: () => time,
    collector: { collect: async meta => ({ meeting: meta, projects: [], sources: [], gaps: [] }) },
    model: { brief: async () => { count++; return 'KCBR project status'; },
      notes: async (_meta, _chunk, transcript) => validateNotes({ summary: 'Migration discussed',
        todos: [{ text: 'Migrate', owner: 'Santi', due_text: 'Friday', source_index: 0, quote: transcript[0].text }] }, transcript) },
    logger: { warn() {} }, ...overrides };
  const runtime = createMeetingAssistance(deps);
  await runtime.init();
  return { runtime, deps, docs, published, saved, count: () => count, advance: ms => { time += ms; } };
}

test('screen text survives restarts and transcript revisions only in the private meeting timeline',async t=>{
  const f=await fixture(t,{financialContent:text=>text.includes('$'),model:{
    async notes(meta,chunk,transcript){
      assert.doesNotMatch(JSON.stringify({meta,chunk,transcript}),/Draft for review|Ready for review/);
      return validateNotes({summary:'Greeting'},transcript);
    }
  }});
  const doc={bot_id:'bot-1',transcript:[{speaker:'A',text:'Hello.'}]};
  f.docs.set(doc.bot_id,doc);
  const save=(seconds,text)=>f.runtime.screen(doc.bot_id,at+seconds*1000,text);
  await save(1,'Draft for review');
  await save(2,'Draft for review');
  await save(3,'Review costs $400');
  await save(4,'test@example.org');
  await save(5,'https://example.test/private');
  await save(6,'Ready for review');
  await save(5,'late');
  const notes=async service=>(await service.decorate(doc,{screenNotes:true})).notes;
  const rows=(await notes(f.runtime)).screen;
  assert.deepEqual(rows.map(v=>v.text),['Draft for review','Ready for review']);
  assert.equal(rows[0].timestamp,new Date(at+1000).toISOString());
  assert.equal((await f.runtime.decorate(doc)).notes.screen,undefined);
  const restarted=createMeetingAssistance(f.deps);
  await restarted.init();
  doc.ended=new Date(at+60000).toISOString();
  await restarted.finished(doc.bot_id);await restarted.tick();
  assert.deepEqual((await notes(restarted)).screen,rows);
  assert.deepEqual((await notes(restarted)).result.todos,[]);
  doc.transcript[0].text='Revised transcript';
  await restarted.finished(doc.bot_id);
  assert.deepEqual((await notes(restarted)).screen,rows);
  assert.equal(doc.transcript.length,1);
  await restarted.remove(doc.bot_id);
  await restarted.screen(doc.bot_id,at+90000,'Late screen update');
  assert.equal(await notes(restarted),undefined);
});

test('screen notes render as escaped text, with no attributed statements or actions',()=>{
  const ctx={escHtml:v=>String(v).replaceAll('<','&lt;')};
  require('node:vm').runInNewContext(require('node:fs').readFileSync(require.resolve('../../public/js/dashboard-transcripts.js'),'utf8'),ctx);
  const html=ctx.renderMeetingAssistance({notes:{status:'pending',screen:[
    {timestamp:new Date(at).toISOString(),text:'Status <img>'}
  ]}});
  assert.match(html,/Shared screen \(1\)/);
  assert.match(html,/Status &lt;img>/);
  assert.doesNotMatch(html,/<img>|Proposed todos/);
});

test('preparation runs near start once, survives restart, and an edited invite refreshes it', async t => {
  const f = await fixture(t);
  await f.runtime.calendar({ ...ev, start_time: new Date(at + 60 * 60000).toISOString() }, 'bot-1');
  await f.runtime.tick();
  assert.equal(f.count(), 0);
  await f.runtime.calendar(ev, 'bot-1');
  await f.runtime.tick();
  assert.equal(f.count(), 1);
  assert.match(f.published[0].brief, /KCBR project/);
  await f.runtime.tick();
  assert.equal(f.count(), 1);
  const restarted = createMeetingAssistance(f.deps);
  await restarted.init();
  await restarted.tick();
  assert.equal(f.count(), 1);
  await restarted.calendar({ ...ev, raw: { ...ev.raw, summary: 'KCBR kickoff' } }, 'bot-1');
  await restarted.tick();
  assert.equal(f.count(), 2);
});

test('notes require ended durable transcripts, are idempotent, and refresh after edits', async t => {
  const f = await fixture(t);
  await f.runtime.calendar(ev, 'bot-1');
  const doc = { bot_id: 'bot-1', ended: null, transcript: [{ speaker: 'John', text: 'Santi will migrate by Friday.' }] };
  f.docs.set('bot-1', doc);
  await f.runtime.finished('bot-1');
  assert.equal(f.runtime.peek('bot-1').notes, undefined);
  doc.ended = new Date(at).toISOString();
  await f.runtime.finished('bot-1');
  await f.runtime.tick();
  let data = await f.runtime.decorate(doc);
  assert.equal(data.notes.status, 'ready');
  assert.equal(data.preparation.status, 'skipped');
  assert.equal(data.notes.result.todos[0].owner, 'Santi');
  await f.runtime.finished('bot-1');
  assert.equal(f.runtime.peek('bot-1').notes.status, 'ready');
  doc.transcript[0].text = 'Alex will migrate by Monday.';
  data = await f.runtime.decorate(doc);
  assert.equal(data.notes.result, undefined, 'stale evidence cannot be displayed');
  await f.runtime.finished('bot-1');
  assert.equal(f.runtime.peek('bot-1').notes.status, 'pending');
  await f.runtime.tick();
  data = await f.runtime.decorate(doc);
  assert.equal(data.notes.result.todos[0].owner, null, 'model cannot retain the old owner');
});

test('cancellations and transcript deletion prevent queued work from being resurrected', async t => {
  const f = await fixture(t);
  await f.runtime.calendar({ ...ev, is_deleted: true }, 'bot-1');
  await f.runtime.tick();
  assert.equal(f.count(), 0);
  await f.runtime.remove('bot-1');
  await f.runtime.calendar(ev, 'bot-1');
  await f.runtime.tick();
  assert.equal(f.count(), 0);
  assert.equal(f.runtime.peek('bot-1').deleted, true);
  assert.equal(f.runtime.peek('bot-1').meta, undefined);
});

test('provider failures stop after three attempts', async t => {
  const f = await fixture(t, { model: { brief: async () => { throw new Error('Unavailable'); } } });
  await f.runtime.calendar(ev, 'bot-1');
  for (let i = 0; i < 3; i++) { await f.runtime.tick(); f.advance(61000); }
  assert.equal(f.runtime.peek('bot-1').prep.status, 'failed');
  assert.equal(f.runtime.peek('bot-1').prep.attempts, 3);
  await f.runtime.tick();
  assert.equal(f.runtime.peek('bot-1').prep.attempts, 3);
});

test('foreground preemption leaves preparation queued and does not spend a retry', async t => {
  const controller = new AbortController();
  const f = await fixture(t, {
    beginBackground: () => ({ allowed: true, signal: controller.signal, release() {} }),
    model: { brief: async () => { controller.abort(); throw new Error('preempted'); } },
  });
  await f.runtime.calendar(ev, 'bot-1');
  await f.runtime.tick();
  assert.equal(f.runtime.peek('bot-1').prep.attempts, 0);
  assert.equal(f.runtime.peek('bot-1').prep.status, 'pending');
});

test('the final pass selects immutable evidence, rejects missing ids and revalidates the source',async()=>{
  const transcript=[{speaker:'Ada',text:'I will send the layout.'},{is_assistant:true,text:'I will send it.'}];
  const drafts=transcript.map((line,source_index)=>({summary:'Layouts',todos:[{
    text:'Send layout',source_index,quote:line.text}]}));
  let keep=[1,2,1];
  const model=require('../../src/surfaces/meeting/assistance-model').createMeetingModel({
    apiKey:()=>'test',post:async()=>({data:{content:[{type:'text',text:JSON.stringify({summary:'Combined',keep})}]}})});
  const result=await model.reconcile({},drafts,transcript);
  assert.equal(result.todos.length,1);
  assert.equal(result.todos[0].owner,'Ada');
  assert.equal(result.todos[0].quote,transcript[0].text);
  keep=[3];
  await assert.rejects(model.reconcile({},drafts,transcript),/evidence selection/);
  const lines=Array.from({length:48},(_,i)=>({speaker:'Ada',text:'I will check sign '+i}));
  const todos=lines.map(({text},source_index)=>({text,source_index,quote:text}));
  keep=lines.map((_,i)=>i+1);
  const merged=await model.reconcile({},[{todos:todos.slice(0,24)},{todos:todos.slice(24)}],lines);
  assert.equal(merged.todos.length,48);
});

test('a truncated draft retries in smaller chunks and a failed legacy job resumes once', async t => {
  const result={ summary:'complete', decisions:[], todos:[], open_questions:[], risks:[] };
  let calls=0;
  const f=await fixture(t,{model:{
    notes:async()=>{
      if (!calls++) throw Object.assign(new Error('Meeting result exceeded output budget'),{code:'NOTES_TRUNCATED'});
      return result;
    },
    reconcile:async(_meta,segments)=>{assert.equal(segments.length,2);return result;}
  }});
  f.docs.set('bot-1',{bot_id:'bot-1',ended:new Date(at).toISOString(),
    transcript:Array.from({length:2},()=>({speaker:'A',text:'a'.repeat(7000)}))});
  await f.runtime.finished('bot-1');
  const record=()=>f.saved.get('meeting-assistance:bot-1').notes;
  const hash=record().transcript_hash;
  await f.runtime.tick();
  assert.equal(record().chunkSize,12000);
  assert.equal(record().attempts,0);
  Object.assign(record(),{status:'failed',error:'Meeting result exceeded output budget',attempts:3,chunkSize:undefined});
  const next=createMeetingAssistance(f.deps);
  await next.init();
  assert.equal(record().chunkSize,12000);
  assert.equal(record().status,'pending');
  await next.tick();
  await next.tick();
  Object.assign(record(),{status:'failed',attempts:3,error:'timeout of 45000ms exceeded'});
  const resumed=createMeetingAssistance(f.deps);
  await resumed.init();
  assert.equal(record().cursor,2);
  assert.equal(record().selectionRetry,true);
  await resumed.tick();
  assert.equal(record().status,'ready');
  assert.equal(record().transcript_hash,hash);
  await resumed.finished('bot-1');
  await resumed.tick();
  assert.equal(calls,3);
});

test('a long meeting receives a final reconciliation after all segments, without duplicating segments', async t => {
  let reconciled = 0;
  const f = await fixture(t, { model: {
    notes: async () => ({ summary: 'segment', decisions: [], todos: [], open_questions: [], risks: [] }),
    reconcile: async (_meta, segments) => {
      reconciled++;
      assert.equal(segments.length, 2);
      return { summary: 'Final decisions after corrections', decisions: [], todos: [], open_questions: [], risks: [] };
    },
  } });
  const doc = { bot_id: 'bot-1', ended: new Date(at).toISOString(), transcript:
    Array.from({ length: 4 }, () => ({ speaker: 'A', text: 'a'.repeat(7000) })) };
  f.docs.set('bot-1', doc);
  await f.runtime.finished('bot-1');
  await f.runtime.tick();
  await f.runtime.tick();
  assert.equal(f.runtime.peek('bot-1').notes.status, 'pending');
  await f.runtime.tick();
  assert.equal(f.runtime.peek('bot-1').notes.status, 'ready');
  await f.runtime.tick();
  assert.equal(reconciled, 1);
});
