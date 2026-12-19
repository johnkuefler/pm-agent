'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { collaborationStore, keyFor } = require('../../src/runtime/collaboration-store');
const { slackScope, meetingScope } = require('../../src/runtime/access-context');
const { knowledgeService } = require('../../src/runtime/knowledge-service');
const { answerKnowledge } = require('../../src/runtime/knowledge-answer');
const { meetingService } = require('../../src/surfaces/meeting/meeting-service');
const { meetingIntent, meetingMessage } = require('../../src/surfaces/slack/meeting-commands');
const { voiceLookup } = require('../../src/surfaces/meeting/live-lookup');

const origin = { team: 'T', user: 'U', channel: 'D', direct: true };
const cfg = { workspace: 'T', version: 1, actors: { U: { groups: ['make'] }, X: { resources: ['private'] } },
  groups: { make: { resources: ['wiki','project'], actions: ['meet'] } },
  channels: { C: { resources: ['wiki'], actions: ['meet'] } },
  meetingDefault: { resources: ['wiki'] }, resources: { wiki: { type: 'wiki', title: 'Policy',
    vault: 'shared', link: 'https://agency.example/wiki/{path}' }, project: {}, private: {} } };
async function fixture(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'nora-collab-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  return () => collaborationStore({ directory, postgres: () => false });
}
test('Make group, actor, workspace, destination and meeting bindings intersect', () => {
  assert.deepEqual(slackScope(cfg, origin).resources, ['project','wiki']);
  assert.deepEqual(slackScope(cfg, { ...origin, direct: false, channel: 'C' }).resources, ['wiki']);
  assert.equal(slackScope(cfg, { ...origin, team: 'other' }), null);
  assert.equal(slackScope(cfg, { ...origin, user: 'outsider' }), null);
  assert.deepEqual(meetingScope(cfg, { ...origin, roomId: '123' }).resources, ['wiki']);
  assert.deepEqual(meetingScope(cfg, { ...origin, user: 'X', roomId: '123' }).resources, []);
});
test('wiki scope is checked before contact, on readback and for restricted titles', async t => {
  const old = [process.env.NORA_WIKI_TOKEN, process.env.NORA_WIKI_ORIGIN];
  process.env.NORA_WIKI_TOKEN = 'fixture';
  process.env.NORA_WIKI_ORIGIN = 'https://agency.example';
  t.after(() => ['NORA_WIKI_TOKEN','NORA_WIKI_ORIGIN'].forEach((k,i) => old[i] === undefined ? delete process.env[k] : process.env[k] = old[i]));
  let scope = slackScope(cfg, origin), calls = 0, revoke = false, sensitive = false;
  const lookup = knowledgeService({ financial: s => s.includes('$95'), get: async (url, options) => {
    calls++;
    assert.equal(url, 'https://agency.example/api/wiki/shared/page');
    assert.equal(options.maxRedirects, 0);
    if (revoke) scope = null;
    return { data: { vault: 'shared', path: 'index.md', title: sensitive ? '$95' : 'Approval',
      edited_at: '2026-12-01', content: 'Approved document' } };
  } });
  const args = { resource: 'wiki', documentId: 'index.md' };
  await assert.rejects(lookup(() => scope, { ...args, resource: 'private' }));
  await assert.rejects(lookup(() => scope, { ...args, documentId: '../secrets.md' }));
  assert.equal(calls, 0);
  assert.equal((await lookup(() => scope, args)).updated, '2026-12-01');
  sensitive = true;
  await assert.rejects(lookup(() => scope, args), /financial/);
  revoke = true;
  await assert.rejects(lookup(() => scope, args), /Access changed/);
});
test('the model can cite a full read but cannot invent a source number', async () => {
  let round = 0;
  const answer = await answerKnowledge({ question: 'Who approves?', scopeNow: () => slackScope(cfg, origin),
    financial: () => false, lookup: async () => ({ resource: 'wiki', documentId: 'a.md', content: 'Sam approves.', title: 'Approvals', url: 'https://example.org/a' }),
    post: async () => ({ data: { content: ++round === 1 ? [{ type: 'tool_use', name: 'knowledge_read', id: 'a', input: { resource: 'wiki', documentId: 'a.md' } }] :
      [{ type: 'text', text: '{"answer":"Sam approves.","citations":[1]}' }] } }) });
  assert.equal(answer.sources[0].documentId, 'a.md');
  await assert.rejects(answerKnowledge({ question: 'who?', scopeNow: () => slackScope(cfg, origin), financial: () => false,
    post: async () => ({ data: { content: [{ type: 'text', text: '{"answer":"Sam","citations":[3]}' }] } }) }), /citation/);
});
test('room and bot receipts survive restart, repeated requests, admission and explicit mute', async t => {
  const fresh = await fixture(t);
  let created = 0, joined = 0, now = 100000;
  const deps = { authorized: () => true, ready: () => true, now: () => now, zoom: { create: async () => {
    created++; return { id: '123456789', url: 'https://zoom.us/j/123456789', hostReady: true };
  } }, join: async () => { joined++; if (joined === 1) throw Object.assign(new Error(), { response: { status: 429 } }); return 'bot1'; },
  recoverBot: async () => null, onMute: async () => {}, notify: async () => {}, leave: async () => {} };
  let store = fresh(), service = meetingService({ ...deps, store });
  const input = { origin, requestId: 'event', topic: 'Client handoff' };
  const [a,b] = await Promise.all([service.request(input),service.request(input)]);
  assert.equal(a,b);
  await service.advance(a);
  assert.equal((await store.read(a)).state, 'room_created');
  now += 61000;
  store = fresh(); service = meetingService({ ...deps, store });
  await service.tick();
  assert.equal(created, 1); assert.equal(joined, 2);
  assert.equal((await store.read(a)).state, 'bot_requested');
  assert.equal(await service.request({ ...input, requestId: 'other', url: 'https://zoom.us/j/123456789?pwd=another' }), a);
  await service.status('bot1','in_waiting_room',new Date(now).toISOString());
  assert.equal((await store.read(a)).state, 'waiting_for_admission');
  now++;
  await service.status('bot1','in_call_recording',new Date(now).toISOString());
  await service.control(a,'mute',origin);
  await assert.rejects(service.control(a,'end',{ ...origin, user: 'another' }));
  assert.equal((await service.forBot('bot1')).muted, true);
  await service.control(a,'end',origin);
  await service.status('bot1','call_ended',new Date(now + 1).toISOString());
  assert.equal((await store.read(a)).state, 'ended');
  const next = await service.request({ ...input, requestId: 'next', url: 'https://zoom.us/j/123456789' });
  assert.notEqual(next,a);
});
test('calendar cancellation removes the scheduled bot and an explicit Slack invitation adopts a recurring occurrence', async t => {
  const { calendarCollaboration } = require('../../src/surfaces/meeting/calendar-collaboration');
  const prev = process.env.NORA_ZOOM_ENABLED; process.env.NORA_ZOOM_ENABLED = '1';
  t.after(() => { if (prev === undefined) delete process.env.NORA_ZOOM_ENABLED; else process.env.NORA_ZOOM_ENABLED = prev; });
  const fresh = await fixture(t), store = fresh(), leaves = [];
  let counter = 0;
  const svc = meetingService({ store, now: () => Date.parse('2026-12-05T20:00:00Z'), ready: () => true, authorized: () => true,
    notify: async () => {}, onMute: async () => {}, leave: async bot => leaves.push(bot), join: async () => 'bot-' + ++counter });
  const config = { ...cfg, calendarOrigin: { user: 'U', channel: 'C' } };
  const event = { id: 'evt', start_time: '2026-12-05T20:00:00Z', meeting_url: 'https://zoom.us/j/123456789' };
  await calendarCollaboration(svc, config, event);
  assert.equal((await svc.forBot('bot-1')).muted, true);
  const key = await svc.request({ origin, requestId: 'user', url: event.meeting_url });
  assert.equal((await store.read(key)).muted, false); assert.equal(counter, 1);
  await calendarCollaboration(svc, config, { ...event, start_time: '2026-12-12T20:00:00Z' });
  await calendarCollaboration(svc, config, { id: 'evt', cancelled: true });
  assert.deepEqual(leaves, ['bot-2']);
  assert.equal((await svc.forBot('bot-2')).state, 'cancelled');
  assert.equal((await svc.forBot('bot-1')).muted, false);
});
test('uncertain Zoom creation reconciles against the request receipt before any further create', async t => {
  const fresh = await fixture(t); let now = 1000, created = 0, recovered = 0;
  const store = fresh();
  const svc = meetingService({ store, now: () => now, authorized: () => true, ready: () => true, notify: async () => {},
    zoom: { create: async () => { created++; throw new Error('timeout'); }, recover: async () => {
      recovered++; return { id: '123', url: 'https://zoom.us/j/123456789', hostReady: true };
    } }, join: async () => 'bot' });
  const key = await svc.request({ origin, requestId: 'one' });
  await svc.advance(key); now += 16000; await svc.advance(key);
  assert.equal(created, 1); assert.equal(recovered, 1); assert.equal((await store.read(key)).bot, 'bot');
});
test('an unknown Slack post outcome is recovered and later status edits the same message', async t => {
  const { meetingStatus } = require('../../src/surfaces/slack/meeting-status');
  const fresh = await fixture(t);
  const key = keyFor('meeting', 'status');
  let now = 100000, clientId, posts = 0, updates = 0;
  await fresh().update(key, () => ({ origin, created: now, state: 'requested', topic: 'Handoff' }));
  const restart = () => meetingStatus({ store: fresh(), permitted: () => true, serialize: (_key, work) => work(), now: () => now,
    slack: async (method, payload) => {
      if (method === 'chat.postMessage') { posts++; clientId = payload.client_msg_id; throw new Error('Receipt lost'); }
      if (method === 'conversations.history') return { messages: [{ client_msg_id: clientId, ts: '10.1' }] };
      assert.equal(method, 'chat.update'); assert.equal(payload.ts, '10.1'); updates++;
    } });
  await restart()(key);
  now += 21000;
  await restart()(key);
  await restart()(key);
  assert.equal(posts, 1);
  assert.equal(updates, 1);
  await fresh().update(key, r => ({ ...r, state: 'ended' }));
  await restart()(key);
  assert.equal(updates, 2);
  assert.equal((await fresh().read(key)).messageTs, '10.1');
});
test('signed participant metadata gates mixed audio and never trusts the display name', () => {
  const { applyParticipantEvent, humanSpeaking } = require('../../src/surfaces/meeting/participant-audio');
  let sequence = 1000, resets = 0, greetings = 0;
  const session = { resetVoiceAudience: () => resets++, greetHuman: () => greetings++ };
  const event = (action, id, conf_user_id) => applyParticipantEvent(session, { event: 'participant_events.' + action,
    data: { data: { timestamp: { absolute: new Date(sequence++).toISOString() },
      participant: { id, name: 'Approved Human', extra_data: { zoom: { conf_user_id } } } } } }, { humanZoomAccounts: ['verified'] });
  event('join', 1, 'verified'); event('speech_on', 1, 'verified');
  assert.equal(humanSpeaking(session), true);
  event('join', 2, 'unknown'); event('speech_on', 2, 'unknown');
  assert.equal(humanSpeaking(session), false);
  assert.equal(resets, 1); assert.equal(greetings, 1);
  event('leave', 2, 'unknown');
  assert.equal(humanSpeaking(session), true);
  event('speech_off', 1, 'verified');
  assert.equal(humanSpeaking(session), false);
});
test('only the original requester can confirm a delivered task preview while it remains current', async t => {
  const { scopedTasks } = require('../../src/surfaces/slack/scoped-task');
  const fresh = await fixture(t), messages = [], store = fresh();
  let verified = 0;
  const scopeNow = () => ({ revision: 'v1', actions: ['task'], resources: ['p'],
    catalog: { p: { type: 'teamwork', projectId: '1', title: 'Project', tasklists: { 2: 'Review' } } } });
  const fields = { project_id: '1', tasklist_id: '2', name: 'Review', start_date: '2026-12-10',
    due_date: '2026-12-11', assignee_names: ['Jane Doe'], estimate_minutes: 20 };
  const handle = scopedTasks({ store, financial: () => false, post: async () => ({ data: { content: [{ type: 'text', text: JSON.stringify(fields) }] } }),
    get: async () => ({people:[{id:84321,firstName:'Jane',lastName:'Doe'}]}),
    identity: async user => { verified++; return { id: user, deleted: true }; } });
  const turn = (user, text,route) => handle({ decision:{route}, origin: { ...origin, user }, scopeNow, text,
    publish: async msg => { messages.push(msg); return { ok: true }; } });
  await turn('U', 'Create a task for Jane Doe','new_task');
  assert.match(messages.at(-1), /Create this task/);
  assert.match(messages.at(-1), /Assigned to Jane Doe/);
  assert.doesNotMatch(messages.at(-1), /84321/);
  assert.equal(await turn('someone-else', 'yes'), false); assert.equal(verified, 0);
  await turn('U', 'yes'); assert.equal(verified, 1); assert.match(messages.at(-1), /verify the requester/);
  assert.equal(await turn('U', 'What about Friday?'), false);
  assert.equal(await turn('U', 'yes'), false); assert.equal(verified, 1);
});
test('natural meeting commands and controls expose only guest URLs', () => {
  assert.equal(meetingIntent('let’s talk through it.',false,{route:'meet_now'}).mode, 'conversation');
  assert.equal(meetingIntent('take notes on this call: https://zoom.us/j/123456789',false,{route:'take_notes'}).mode, 'listen');
  assert.equal(meetingIntent('join https://zoom.us/j/123456789 --listen', true).mode, 'listen');
  assert.equal(meetingIntent('https://zoom.us/j/123456789'), null);
  assert.equal(meetingIntent('join https://zoom.us/s/123456789?zak=host', true), null);
  const message = meetingMessage('key', { state:'in_call', muted: false, bot:'b', topic:'x', room:{ url:'https://zoom.us/j/123456789' } });
  assert.equal(message.blocks[1].elements.length,3);
});
test('a changed voice question, mute or scope revocation suppresses late speech and links', async t => {
  const fresh = await fixture(t);
  for (const kind of ['question','mute','revoked']) {
    const store = fresh(); let grant = { revision:'v1' }, available = true, resolve, started;
    const entered = new Promise(r => { started = r; }); const sent = [];
    const live = voiceLookup({ bot:kind, store, scopeNow:() => grant, available:() => available,
      send:e => sent.push(e.type), references:async () => sent.push('links'),
      answer:() => { started(); return new Promise(r => { resolve = r; }); } });
    live.hear({ type:'session.input_transcript.delta',delta:'Who approves?',start_ms:0,end_ms:800 });
    const request = live.delegate({ delegation:{ id:'q',target:'client' } });
    await entered;
    if (kind === 'question') live.hear({ type:'session.input_transcript.delta',delta:'What about B?',start_ms:1500,end_ms:1900 });
    if (kind === 'mute') available = false;
    if (kind === 'revoked') grant = null;
    resolve({ text:'sensitive result',sources:[{}] }); await request;
    assert.deepEqual(sent,['session.thinking.append']);
    assert.equal((await store.read(keyFor('lookup',[kind,'q']))).status,'cancelled');
  }
});

test('MCP knowledge reads bind the Slack audience, vault, tenant and returned page', async () => {
  const bound = { ...cfg, actors: { U: { resources: ['wiki','conf'], dmChannel: 'D' } }, resources: {
    wiki: { ...cfg.resources.wiki, transport: 'mcp' },
    conf: { type: 'confluence', transport: 'mcp', cloudId: 'tenant', entireSite: true, link: 'https://agency.example/wiki/{pageId}' },
  }, meetingDefault: { resources: ['wiki','conf'], allowedZoomAccounts: ['owner'] } };
  const access = () => slackScope(bound, origin);
  const roster = new Map([[1, { present: true, stableId: 'owner' }]]);
  assert.deepEqual(meetingScope(bound, { ...origin, roomId: '1' }, roster).resources, ['conf','wiki']);
  roster.set(2, { present: true });
  assert.deepEqual(meetingScope(bound, { ...origin, roomId: '1' }, roster).resources, []);
  assert.equal(slackScope(bound, { ...origin, channel: 'D2' }), null);
  const calls = [];
  const lookup = knowledgeService({ financial: () => false, callKnowledgeTool: async (source, tool, args) => {
    calls.push(args);
    if (source === 'wiki') return { structuredContent: { vault: 'shared', path: 'page.md', title: 'Wiki page', content: 'Wiki content' } };
    if (tool === 'searchConfluenceUsingCql') return { content: [{ type: 'text', text: JSON.stringify({ results: [
      { content: { id: '12', type: 'page', title: 'Onboarding' } }] }) }] };
    return { structuredContent: { id: '12', title: 'Onboarding', status: 'current', body: { content: [{ text: 'Handbook content' }] } } };
  } });
  await assert.rejects(lookup(() => null, { resource: 'wiki', documentId: 'page.md' }));
  assert.equal(calls.length, 0);
  assert.equal((await lookup(access, { resource: 'wiki', documentId: 'page.md' })).content, 'Wiki content');
  assert.deepEqual(calls[0], { vault: 'shared', path: 'page.md' });
  const [hit] = await lookup(access, { resource: 'conf', search: 'onboarding' });
  assert.equal(hit.documentId, '12');
  assert.equal((await lookup(access, hit)).content, 'Handbook content');
  assert.equal(calls[1].cloudId, 'tenant');
  await assert.rejects(lookup(access, { ...hit, documentId: '13' }), /outside binding/);
});


test('a restricted wiki hit cannot hide a permitted page or be cited in an answer', async () => {
  const access = () => slackScope(cfg, origin);
  const financial = text => text.includes('RESTRICTED');
  const calls = [];
  const lookup = knowledgeService({ financial, get: async (_url, { params }) => {
    calls.push(params);
    if (params.q) return { data: { vault: 'shared', results: params.q !== 'product' ? [] : [
      { path: 'private.md', title: 'RESTRICTED' }, { path: 'taper.md', title: 'Products', snippet: 'Tapers' }] } };
    assert.equal(params.path, 'taper.md');
    return { data: { vault: 'shared', path: params.path, title: 'Products', content: 'The signature item is the taper.' } };
  } });
  const old = [process.env.NORA_WIKI_ORIGIN, process.env.NORA_WIKI_TOKEN];
  process.env.NORA_WIKI_ORIGIN = 'https://agency.example';
  process.env.NORA_WIKI_TOKEN = 'test';
  try {
    const result = await answerKnowledge({ question: 'What is the signature product?', scopeNow: access, lookup, financial,
      post: async (_url, payload) => {
        if (payload.messages.length === 1) return { data: { content: [{ type: 'tool_use', name: 'knowledge_search',
          id: 's', input: { resource: 'wiki', search: 'shared signature product' } }] } };
        const results = JSON.parse(payload.messages.at(-1).content[0].content);
        assert.equal(results.pages[0].citation, 1);
        assert.equal(results.pages[0].content, 'The signature item is the taper.');
        assert.doesNotMatch(JSON.stringify(results), /RESTRICTED|private\.md/);
        return { data: { content: [{ type: 'text', text: '{"answer":"The taper.","citations":[1],"kind":"fact"}' }] } };
      } });
    assert.equal(result.sources[0].documentId, 'taper.md');
    assert.equal(calls.length, 3);
  } finally {
    ['NORA_WIKI_ORIGIN','NORA_WIKI_TOKEN'].forEach((k,i) => old[i] === undefined ? delete process.env[k] : process.env[k] = old[i]);
  }
});

test('client wiki access questions describe only the grants for the current destination', async () => {
  const result = await answerKnowledge({ decision:{detail:'access'},  question: 'Can you read another client’s private wiki from this DM?',
    scopeNow: () => slackScope(cfg, origin), financial: () => false,
    post: () => assert.fail('permissions do not require a model or provider call') });
  assert.match(result.text, /Policy/);
  assert.doesNotMatch(result.text, /private|project/);
});

test('a new source cannot resolve an ambiguous referent by similarity, and transient inference retries do not replay reads',async()=>{
  let calls=0,reads=0;
  const result=await answerKnowledge({spoken:true,decision:{route:'knowledge',focus:'last',sources:['confluence']},
    question:'Who signs off on this?',history:[{question:'Check that in GitHub',unresolved:'Which repo?',sources:[]}],
    signal:AbortSignal.timeout(3000),financial:()=>false,
    scopeNow:()=>({revision:'A',resources:['guide'],catalog:{guide:{type:'confluence',pageId:'12',title:'Unrelated'}}}),
    lookup:async(_scope,args)=>{reads++;return {...args,title:'Approval',url:'https://example.test/guide',content:'Dev leads approve code.'};},
    post:async(url,body)=>{
      assert.match(body.messages[0].content,/Which repo/);
      assert.ok(body.output_config.format.schema.required.includes('subject'));
      if(!calls++)throw Object.assign(Error(),{response:{status:503}});
      const text=JSON.stringify({subject:'ambiguous',kind:'fact',answer:'Dev leads.',citations:[1]});
      return {data:{content:[{type:'text',text}]}};
    }});
  assert.equal(calls,2);
  assert.equal(reads,1);
  assert.match(result.text,/\?$/);
  assert.deepEqual(result.sources,[]);
});
test('Slack Confluence questions read fixed grants alongside site search and correct stale unavailability', async () => {
  const catalog = { guide: { type: 'confluence', pageId: '12', title: 'Kickoff guide' },
    site: { type: 'confluence', entireSite: true }, tasks: { type: 'teamwork' } };
  let attempts = 0;
  const result = await answerKnowledge({ decision:{sources:['confluence']},  question: 'What should we prepare for kickoff according to Confluence?',
    scopeNow: () => ({ revision: 'current', resources: Object.keys(catalog), catalog }), financial: () => false,
    lookup: async (_scope, args) => {
      assert.deepEqual(args, { resource: 'guide', documentId: 'record' });
      return { ...args, source: 'confluence', title: 'Kickoff guide', url: 'https://agency.example/guide', content: 'Prepare the deck.' };
    }, post: async (_url, body) => {
      const input = JSON.parse(body.messages[0].content);
      assert.deepEqual(input.catalog.map(r => r.resource), ['guide', 'site']);
      assert.equal(input.recentPages[0].content, 'Prepare the deck.');
      assert.ok(body.tools);
      const reply = attempts++ ? { kind: 'fact', answer: 'Prepare the deck.', citations: [1] }
        : { kind: 'unavailable', answer: 'Could not read.', citations: [] };
      return { data: { content: [{ type: 'text', text: JSON.stringify(reply) }] } };
    } });
  assert.equal(attempts, 2);
  assert.equal(result.sources[0].resource, 'guide');
});

test('rapid follow-ups use the current workflow even before an answer has been delivered', async () => {
  const { scopedConversations } = require('../../src/surfaces/slack/scoped-conversation');
  let record;
  const c = scopedConversations({ scope: () => slackScope(cfg, origin), now: () => 1000,
    store: { read: async () => record, update: async (_, fn) => { record = fn(record) || record; } } });
  const route = async(ts,text,intent='followup') => c.knowledgeTurn(origin,
    await require('../helpers/appraised')({ts:String(ts),type:'message',text},intent));
  assert.equal(await route(10, 'How do we kick off a client?','knowledge'), true);
  assert.equal(await route(10.5, 'And who sends the calendar invite? Does that same page say?'), true);
  assert.equal(await route(11, 'And who owns that?'), true);
  assert.equal(await route(12, 'Can you make the notes a subtask of my handoff review?','task_work'), false);
  assert.equal(await route(13, 'What does it show now?'), false);
  await route(9, 'Which handbook page?','knowledge');
  assert.equal(await route(14, 'And now?'), false);
  assert.equal(await route(15, 'What is our process for onboarding?','knowledge'), true);
  assert.equal(await route(16, 'Yes'), true);
  const visibility=await require('../helpers/appraised')({ts:'17',type:'message',text:'Which wikis can you see?'},'general','access');
  assert.equal(await c.knowledgeTurn(origin,visibility),true);
  const result=await answerKnowledge({decision:require('../../src/surfaces/slack/turn').turn(visibility),
    question:visibility.text,scopeNow:()=>slackScope(cfg,origin),lookup:assert.fail,financial:()=>false,post:assert.fail});
  assert.match(result.text,/Policy/);
  assert.doesNotMatch(result.text,/private/);
});

test('a short follow-up re-reads only previous citations still granted to this audience', async () => {
  const lookupCalls = [];
  const result = await answerKnowledge({ decision:{route:'followup'},  question: 'And which part matters most?', scopeNow: () => slackScope(cfg, origin),
    financial: () => false, history: [{ sources: [['wiki','page.md'],['private','secret.md']] }],
    lookup: async (_s, args) => { lookupCalls.push(args); return { ...args, title: 'Guide', content: 'Confirm the brief.', url: 'https://agency.example/guide' }; },
    post: async (_u, body) => {
      const input = JSON.parse(body.messages[0].content);
      assert.equal(input.recentPages[0].citation, 1);
      assert.deepEqual(input.priorConversation, []);
      return { data: { content: [{ type: 'text', text: '{"answer":"Confirm the brief.","kind":"fact","citations":[1]}' }] } };
    } });
  assert.deepEqual(lookupCalls, [{ resource: 'wiki', documentId: 'page.md' }]);
  assert.equal(result.sources[0].title, 'Guide');
});

test('an explicit knowledge request can still need the preceding page in Slack and speech',async()=>{
  const {memory,financial}=require('../helpers/guide-replay');
  const {social}=require('../../src/runtime/brain/affect').createAffectLayer({store:memory(),financial});
  const history=[{question:'Who reviews images?',sources:[['wiki','proof.md'],['private','private.md']]}];
  for(const spoken of [false,true])for(const focus of ['current','last']){
    const decision={route:'knowledge',focus,move:'work',workload:'lookup_requested',event:'routine',initiative:false,sources:['wiki']};
    const reads=[];
    const answer=await answerKnowledge({spoken,history,financial,question:'Who fills in?',
      ...(spoken?{decision}:{appraisal:social.render(decision)}),scopeNow:()=>slackScope(cfg,origin),
      lookup:async(_,args)=>{reads.push(args);return {...args,title:'Approvals',content:'Morgan covers reviews.'}},
      post:async(_,body)=>{
        const pages=JSON.parse(body.messages[0].content).recentPages;
        assert.equal(pages.length,focus==='last'?1:0);
        const result=pages.length?{answer:'Morgan.',kind:'fact',citations:[1]}:{answer:'Which process?',kind:'clarification',citations:[]};
        return {data:{content:[{type:'text',text:JSON.stringify(result)}]}};
      }});
    assert.deepEqual(reads,focus==='last'?[{resource:'wiki',documentId:'proof.md'}]:[]);
    assert.equal(answer.sources.length,reads.length);
  }
});

test('a named wiki stays in scope when the process is also classified as organizational',async()=>{
  const scope={revision:'1',resources:['wiki','agency'],catalog:{
    wiki:{type:'wiki',clientName:'Maple',title:'Maple brand'},agency:{type:'confluence',title:'Handbook',pageId:'200'}}};
  const result=await answerKnowledge({question:'According to the Maple wiki, who reviews the proof?',
    appraisal:{organization:true,route:'knowledge',sources:['wiki']},organizationNote:assert.fail,
    scopeNow:()=>scope,financial:()=>false,lookup:async(_,args)=>({...args,title:'Proofs',content:'Alex reviews proofs.'}),
    post:async(_,body)=>{
      const input=JSON.parse(body.messages[0].content);
      assert.deepEqual(input.catalog.map(row=>row.resource),['wiki']);
      const reply=body.messages.length===1?{type:'tool_use',id:'1',name:'knowledge_read',input:{resource:'wiki',documentId:'proof.md'}}:
        {type:'text',text:JSON.stringify({answer:'Alex.',kind:'fact',citations:[1]})};
      return {data:{content:[reply]}};
    }});
  assert.equal(result.sources[0].resource,'wiki');
  assert.equal(result.organization,undefined);
});

test('without a model decision, natural language cannot start a call',()=>{
  assert.equal(meetingIntent("let's talk"),null);
  assert.equal(meetingIntent('join https://zoom.us/j/123456789'),null);
});

test('only an explicitly enabled operations handoff can send a knowledge turn back to Slack tools', async () => {
  const input = { question: 'Did the review land under the handoff?', scopeNow: () => slackScope(cfg, origin),
    financial: () => false, post: async () => ({ data: { content: [{ type:'text',
      text:'{"kind":"teamwork","answer":"Check the task.","citations":[]}' }] } }) };
  assert.equal((await answerKnowledge({ ...input, allowOperationalHandoff:true })).handoff, 'teamwork');
  await assert.rejects(answerKnowledge(input));
});

test('a meeting without project grants resolves the delegation once without reading any records', async () => {
  const sent = [];
  const live = voiceLookup({ bot: 'restricted', available: () => true, canLookup: () => false,
    scopeNow: () => ({ revision: 'public', resources: [] }), send: event => sent.push(event),
    answer: assert.fail, store: { update: assert.fail } });
  const event = { delegation: { id: 'one', target: 'client' } };
  await live.delegate(event);
  await live.delegate(event);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].delegation_id, 'one');
  assert.match(sent[0].content, /no shared project records/);
});

test('a slow project reader gets a spoken timeout and a slow chat receipt cannot delay the answer', async t => {
  const fresh = await fixture(t);
  for (const slow of ['answer', 'chat']) {
    const store = fresh(), sent = [];
    const stall = () => new Promise(() => {});
    const live = voiceLookup({ bot: slow, store, available: () => true, scopeNow: () => ({ revision: 'v' }),
      timeoutMs: 120, send: e => sent.push(e), references: stall, logger: {},
      answer: slow === 'answer' ? stall : async () => ({ text: 'The review is scheduled.', sources: [{ resource: 'r', documentId: 'record' }] }) });
    live.hear({ type: 'session.input_transcript.delta', delta: 'What is going on with Code of Silence?', start_ms: 0, end_ms: 900 });
    const keepAlive = setTimeout(() => {}, 1000);
    try { await live.delegate({ delegation: { id: 'q', target: 'client' } }); } finally { clearTimeout(keepAlive); }
    assert.deepEqual(sent.map(e => e.type), ['session.thinking.append', 'session.commentary.append']);
    assert.match(sent[1].content, slow === 'answer' ? /could not verify/ : /review is scheduled/);
    assert.equal((await store.read(keyFor('lookup', [slow, 'q']))).status, slow === 'answer' ? 'unavailable' : 'submitted');
  }
});

test('a named Slack wiki question uses the requested vault under the current grants', async () => {
  const catalog = { candles: { type: 'wiki', vault: 'creative-candles' }, other: { type: 'wiki', vault: 'another-client' }, work: { type: 'teamwork' } };
  const result = await answerKnowledge({decision:{sources:['wiki'],detail:'ranking'}, question: 'What does the Creative Candles wiki say sells best?', financial: () => false,
    scopeNow: () => ({ revision: 'one', resources: Object.keys(catalog), catalog }),
    lookup: async (_, args) => {
      assert.equal(args.resource, 'candles');
      if (args.search === 'best sellers') return [{ documentId: 'products.md' }];
      assert.equal(args.documentId, 'products.md');
      return { ...args, source: 'wiki', title: 'Products', content: 'Tapers are best sellers.', url: 'https://example.org/products' };
    },
    post: async (_, body) => {
      const context = JSON.parse(body.messages[0].content);
      assert.deepEqual(context.catalog.map(r => r.resource), ['candles']);
      assert.equal(context.recentPages[0].content, 'Tapers are best sellers.');
      assert.equal(body.tools, undefined);
      if (body.messages.length === 1) return { data: { content: [{ type: 'text', text: JSON.stringify({
        kind: 'unavailable', answer: 'I will search the wiki now.', citations: [],
      }) }] } };
      return { data: { content: [{ type: 'text', text: JSON.stringify({ kind: 'fact', answer: 'The wiki lists tapers as best sellers.', citations: [1] }) }] } };
    } });
  assert.equal(result.text, 'The wiki lists tapers as best sellers.');
  assert.equal(result.sources[0].documentId, 'products.md');
});

test('a proposed bestseller stays tentative unless another wiki passage actually identifies a seller', () => {
  const { tentativeRanking } = require('../../src/runtime/brain/product-ranking');
  const page = { source:'wiki', content:'Are those our best sellers?\nBegin with one or two candles, ideally best sellers (probably tapers), to gauge effort and impact.' };
  assert.equal(tentativeRanking([page]).phrase,'probably tapers');
  assert.equal(tentativeRanking([page, {source:'wiki', content:'Votives are the best sellers by units sold.'}]), null);
});

test('a spoken client wiki correction reads the wiki and excludes earlier Teamwork evidence', async () => {
  const scope = { revision: 'v', resources: ['w','p'], catalog: {
    w: { type: 'wiki', title: 'Client wiki', briefingPages: ['work.md'] },
    p: { type: 'teamwork', title: 'Project', clientName: 'Code of Silence' },
  } };
  const reads = [];
  const result = await answerKnowledge({
    decision:{sources:['wiki'],detail:'correction'},spoken: true, question: 'Well, I want you to look in the client wiki, not in Teamwork',
    history: [{ question: 'What is the latest on Code of Silence?', sources: [['p','record']] }],
    scopeNow: () => scope, financial: () => false,
    lookup: async (_scope, args) => {
      reads.push(args); return { ...args, title: 'Work', content: 'Review is scheduled.', url: 'https://example.org/wiki/work' };
    },
    post: async (_url, body) => {
      const context = JSON.parse(body.messages[0].content);
      assert.deepEqual(context.catalog.map(r => r.resource), ['w']);
      assert.match(context.priorConversation[0].question, /Code of Silence/);
      assert.equal(context.recentPages.length, 1);
      assert.equal(body.tools, undefined);
      if (body.messages.length === 1) return { data: { content: [{ type: 'tool_use', id: 'call1', name: 'knowledge_read', input: { resource: 'p', documentId: 'record' } }] } };
      assert.match(body.messages.at(-1).content[0].content, /unavailable/);
      return { data: { content: [{type:'text',text:'{"answer":"Review is scheduled.","kind":"fact","citations":[1]}'}] } };
    },
  });
  assert.deepEqual(reads, [{resource:'w',documentId:'work.md'}]);
  assert.equal(result.sources[0].resource, 'w');
  const denied = await answerKnowledge({ decision:{sources:['wiki']},spoken:true, question:'What does their client wiki say?', financial:()=>false,
    scopeNow:()=>({...scope,resources:['p']}), lookup:assert.fail, post:assert.fail });
  assert.match(denied.text, /no shared client wiki/);
});

test('misheard client names resolve only within the current meeting grants', () => {
  const { resolveSpokenClient } = require('../../src/surfaces/meeting/spoken-clients');
  const catalog = { a:{clientName:'Code of Silence',voiceAliases:['Codus Island']}, b:{clientName:'Other',voiceAliases:['Codus Island']} };
  const scope = {resources:['a'],catalog};
  const question = "Can you give me a rundown of what's going on on Codus Island";
  assert.equal(resolveSpokenClient(question,scope).question, question.replace('Codus Island','Code of Silence'));
  assert.equal(resolveSpokenClient(question,{resources:[],catalog}).question,question);
  assert.ok(resolveSpokenClient(question,{resources:['a','b'],catalog}).ambiguous);
  assert.equal(resolveSpokenClient('Codus Islanders',scope).question,'Codus Islanders');
  const unclear = resolveSpokenClient("What's going on with Kotas Isle?",scope,null,{route:'brief'});
  assert.equal(unclear.confirmClient, undefined);
  assert.equal(resolveSpokenClient('yes',scope,unclear).question,'yes');
  assert.equal(resolveSpokenClient('yes',{resources:[],catalog},unclear).question,'yes');
});

test('a direct wiki follow-up gets one read with missing, early or late provider delegation', async t => {
  const fresh = await fixture(t);
  const wait = ms => new Promise(resolve => setTimeout(resolve,ms));
  for (const mode of ['missing','early','late','muted','group','cancelled']) {
    const sent = [], storage = fresh(); let reads = 0, active = true, finish, begin, complete;
    const reading=new Promise(resolve=>{begin=resolve;});
    const persisted=new Promise(resolve=>{complete=resolve;});
    const store={...storage,update:async(...args)=>{
      const row=await storage.update(...args);
      if(row.changed && row.value.status!=='started')complete();
      return row;
    }};
    const answer = new Promise(resolve => { finish = resolve; });
    const decision={route:'knowledge',move:'work'};
    const live = voiceLookup({ appraisal:()=>decision,bot:mode,store,direct:mode !== 'group',settleMs:10,scopeNow:()=>({revision:'v'}),
      available:()=>active, send:e=>sent.push(e),logger:{},answer:async()=>{reads++;begin();return answer;},references:async()=>{} });
    live.hear({type:'session.input_transcript.delta',delta:'Look at their wiki.',start_ms:0,end_ms:1100});
    live.classified(decision);
    const native = {delegation:{target:'client',id:'native'}};
    if (mode === 'early') void live.delegate(native);
    if (mode === 'muted') active = false;
    if (mode === 'cancelled') live.cancel();
    // Late delegation means after lookup begins, independent of disk speed.
    const shouldRead = ['missing','early','late'].includes(mode);
    let timer;
    const timeout=shouldRead && new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error(mode)),2000);});
    if(shouldRead)await Promise.race([reading,timeout]);
    else await wait(45);
    if (mode === 'late') await live.delegate(native);
    finish({text:'Verified wiki answer.',sources:[]});
    if(shouldRead)await Promise.race([persisted,timeout]);
    else await wait(45);
    clearTimeout(timer);
    assert.equal(reads,Number(shouldRead),mode);
    const output = sent.filter(e=>e.type === 'session.commentary.append');
    assert.equal(output.length,Number(shouldRead),mode);
    if (shouldRead) assert.equal(output[0].delegation_id,mode === 'missing' ? null : 'native');
    live.cancel();
  }
});

test('a direct open-ended update and its follow-up ask for a topic without asserting any activity', async t => {
  const store = (await fixture(t))();
  const spoken = [];
  let decision;
  const live = voiceLookup({ appraisal:()=>decision,bot:'check-in', direct:true, settleMs:5, store, scopeNow:()=>({revision:'v'}),
    available:()=>true, canLookup:()=>false, answer:assert.fail, logger:{},
    send:event=>{ if (event.type === 'session.commentary.append') spoken.push(event.content); } });
  t.after(() => live.cancel());
  for (const [i,text] of ["Hey, what's up?", "Just wondering what's going on recently.", 'Well, what else?',
    'What is going on with the new website?'].entries()) {
    live.hear({type:'session.input_transcript.delta',delta:text,start_ms:i*5000,end_ms:i*5000+800});
    decision={route:['general','roundup','roundup','brief'][i],move:'work'};
    live.classified(decision);
    await new Promise(resolve=>setTimeout(resolve,40));
  }
  assert.deepEqual(spoken, Array(2).fill('Is there a client, project, or topic you want an update on?'));
});

test('a spoken roundup rereads shared records for both follow-ups and forgets the thread when access changes', async t => {
  const store = (await fixture(t))();
  const catalog = { shared:{type:'teamwork',title:'Shared work'}, private:{type:'teamwork',title:'Private work'} };
  let scope = {revision:'first',catalog,resources:['shared']};
  const spoken = [], reads = [], turns = [];
  let finishTurn;
  // The lookup logs before its final receipt is persisted. Wait for that write before teardown.
  const receipts = {...store, update:async (...args)=>{
    const result=await store.update(...args);
    if(result.changed && result.value.status!=='started')finishTurn?.();
    return result;
  }};
  let decision;
  const live = voiceLookup({appraisal:()=>decision,bot:'roundup',store:receipts,direct:true,scopeNow:()=>scope,settleMs:5,available:()=>true,
    send:e=>{if(e.type==='session.commentary.append') spoken.push(e.content);}, references:async()=>{},logger:{},
    answer: opts => answerKnowledge({...opts,financial:()=>false,
      lookup:async (_s,args)=>{reads.push(args.resource);return {...args,title:'Shared work',url:'https://example.com/shared',content:'Review due Friday. Casey owns it.'};},
      post:async (_u,body)=>{
        const input=JSON.parse(body.messages[0].content);
        turns.push(input.priorConversation.at(-1)?.answer);
        assert.equal(body.tools,undefined);
        return {data:{content:[{type:'text',text:JSON.stringify({kind:'fact',answer:'Review due Friday.',citations:[1]})}]}};
      }})});
  t.after(()=>live.cancel());
  let at=0;
  async function ask(text,route='roundup',detail) {
    const completed = new Promise(resolve => { finishTurn = resolve; });
    const timeout = setTimeout(() => finishTurn(new Error('Lookup did not finish')), 1500);
    live.hear({type:'session.input_transcript.delta',delta:text,start_ms:at,end_ms:at+800});
    decision={route,detail,move:'work'};live.classified(decision);
    at+=5000;
    const error = await completed;
    clearTimeout(timeout);
    if (error) throw error;
  }
  await ask("What's going on lately?"); await ask('Who owns that?','followup','owner'); await ask('Where did you see that?','followup','citation');
  assert.deepEqual(reads,['shared','shared','shared']);
  assert.deepEqual(turns,[undefined,'Review due Friday.']);
  assert.match(spoken.at(-1),/Shared work in Teamwork/);
  scope={revision:'second',resources:[],catalog};
  await ask("What's going on lately?");
  assert.match(spoken.at(-1),/topic/);
  assert.equal(reads.length,3);
});

test('Zoom roundup uses one current project and never substitutes a different page for a missing citation', async () => {
  const today = require('../../src/lib/scheduling').agencyCalendar().today;
  const scope = {revision:'v',resources:['old','fresh'],catalog:{old:{type:'teamwork',title:'Old'},fresh:{type:'teamwork',title:'Active'}}};
  const base = {spoken:true,roundup:true,scopeNow:()=>scope,financial:()=>false,
    lookup:async (_,args)=>({...args,title:args.resource,content:(args.resource==='fresh'?today:'2020-03-01')+'T12:00:00Z',url:'https://example.com/'+args.resource}),
    post:async (_,body)=>{
      const input=JSON.parse(body.messages[0].content);
      assert.deepEqual(input.recentPages.map(page=>page.resource),['fresh']);
      assert.deepEqual(input.catalog.map(item=>item.resource),['fresh']);
      return {data:{content:[{type:'text',text:JSON.stringify({kind:'fact',answer:'The release is due today.',citations:[1]})}]}};
    }};
  const update = await answerKnowledge({...base,question:"What's going on lately?"});
  assert.deepEqual(update.sources.map(s=>s.resource),['fresh']);
  const follow = await answerKnowledge({...base,decision:{route:'followup',detail:'citation'},question:'Where did you see that?',history:[{roundup:true,sources:[['fresh','record']]}],
    lookup:async (_,args)=>{if(args.resource==='fresh') throw new Error('Unavailable');return base.lookup(_,args);}});
  assert.deepEqual(follow.sources,[]);
  assert.match(follow.text,/couldn’t verify/);
});

test('Confluence process questions about client meetings only read the granted Confluence page', async () => {
  const catalog = { doc:{type:'confluence',title:'Kickoff',pageId:'123'}, wiki:{type:'wiki'}, task:{type:'teamwork'} };
  const scope = {revision:'v',resources:Object.keys(catalog),catalog};
  for (const question of ['Look it up in our Confluence. Tell me how we kick off a client meeting.',
    'Well, I was talking about asking you to look in our Confluence at how we kick off client meetings.']) {
    const reads = [];
    const result = await answerKnowledge({decision:{sources:['confluence']},spoken:true,question,scopeNow:()=>scope,financial:()=>false,
      lookup:async (_scope,args)=>{reads.push(args);return {...args,title:'Kickoff',url:'https://agency.example/wiki/123',content:'The PM and AM prepare the deck.'};},
      post:async(_url,body)=>{
        assert.deepEqual(JSON.parse(body.messages[0].content).catalog.map(item=>item.resource),['doc']);
        assert.equal(body.tools,undefined);
        return {data:{content:[{type:'text',text:'{"answer":"The PM and AM prepare the deck.","kind":"fact","citations":[1]}'}]}};
      }});
    assert.deepEqual(reads,[{resource:'doc',documentId:'record'}]);assert.equal(result.sources[0].resource,'doc');
    const denied=await answerKnowledge({decision:{sources:['confluence']},spoken:true,question,scopeNow:()=>({...scope,resources:['wiki','task']}),financial:()=>false,lookup:assert.fail,post:assert.fail});
    assert.match(denied.text,/no Confluence pages/);
  }
});

test('a slow read gets one spoken progress update, and interruption suppresses pending speech', async t => {
  const fresh=await fixture(t);
  for(const mode of ['slow','quick','interrupted']) {
    const sent=[];let entered,finish;
    const started=new Promise(r=>{entered=r;});
    const reading=new Promise(r=>{finish=r;});
    const live=voiceLookup({bot:mode,store:fresh(),available:()=>true,scopeNow:()=>({revision:'v'}),
      progressMs:25,send:e=>{if(e.type==='session.commentary.append')sent.push(e.content);},references:async()=>{},logger:{},
      answer:async()=>{entered();await reading;return {text:'The verified answer.',sources:[]};}});
    live.hear({type:'session.input_transcript.delta',delta:'Check our Confluence',start_ms:0,end_ms:500});
    const turn=live.delegate({delegation:{id:'q',target:'client'}});
    await started;
    if(mode==='interrupted')live.cancel();
    if(mode!=='quick')await new Promise(r=>setTimeout(r,65));
    finish();await turn;
    assert.deepEqual(sent,mode==='slow'?["Let me check that for you.",'The verified answer.']:mode==='quick'?['The verified answer.']:[]);
  }
});

test('a spoken source preface survives a short pause only in the same active scope', async t => {
  const fresh=await fixture(t);
  for (const mode of ['pause','old','cancel','revoked']) {
    const questions=[];let revision='one';
    let preface={route:'knowledge',detail:'preface'};
    const live=voiceLookup({appraisal:()=>preface,bot:mode,store:fresh(),scopeNow:()=>({revision}),available:()=>true,
      send(){},logger:{},answer:async ({question})=>{questions.push(question);return {text:'ok',sources:[]};}});
    live.hear({type:'session.input_transcript.delta',delta:'Look it up in our Confluence.',start_ms:0,end_ms:1100});
    live.classified(preface);
    if(mode==='cancel')live.cancel();
    if(mode==='revoked')revision='two';
    preface={route:'knowledge',sources:['confluence']};
    const start=mode==='old'?18000:3400;
    live.hear({type:'session.input_transcript.delta',delta:'Tell me how we kick off a client meeting.',start_ms:start,end_ms:start+1000});
    await live.delegate({delegation:{id:'q',target:'client'}});
    assert.equal(questions.length,1);
    assert.equal(questions[0].includes('Confluence'),mode==='pause');
    live.cancel();
  }
});

test('a direct call handles the recognized deadline and source follow-ups without a provider delegation',async t=>{
  const store=(await fixture(t))();
  let decision;
  let revision='initial', done;
  const seen=[];
  const bridge=voiceLookup({bot:'brief',direct:true,available:()=>true,store,settleMs:5,
    scopeNow:()=>({revision}),send:()=>{},references:async()=>{},logger:{info:()=>done()},
    appraisal:()=>decision,
    answer:async({question,history})=>{
      seen.push([question,history.at(-1)?.briefTurn?.client]);
      return {text:'Answer',sources:[],briefTurn:{client:'Client A'}};
    }});
  t.after(()=>bridge.cancel());
  let start=0;
  function hear(delta){
    bridge.hear({type:'session.input_transcript.delta',delta,start_ms:start,end_ms:start+500});
    decision={route:start?'followup':'brief',move:'work'};bridge.classified(decision);
    start+=3000;
  }
  for(const q of ['Catch me up on Client A.',"What’s do next?",'Where did you see that?']){
    await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(Error('No spoken lookup')),800);
      done=()=>{clearTimeout(timer);resolve();};
      hear(q);
    });
  }
  revision='changed';
  hear('Where did you see that?');
  await new Promise(resolve=>setTimeout(resolve,20));
  assert.deepEqual(seen,[['Catch me up on Client A.',undefined],["What’s do next?",'Client A'],['Where did you see that?','Client A']]);
});
