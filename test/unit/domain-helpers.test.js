'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nora-domain-'));
process.env.NORA_DATA_DIR = dataDir;
process.env.NORA_TEST_MODE = '1';
delete process.env.DATABASE_URL;
delete process.env.DATABASE_PUBLIC_URL;

const { __test: helpers } = require('../../server');
const { readServerSource } = require('../helpers/server-source');

test.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

test('financial content detector catches sensitive values without flagging ordinary prose', () => {
  assert.equal(helpers.containsFinancialContent('The project has a $45,000 budget'), true);
  assert.equal(helpers.containsFinancialContent('Our margin is 31%'), true);
  assert.equal(helpers.containsFinancialContent('The launch is on Friday'), false);
});

test('task effort estimates and scheduling questions do not trigger financial refusal', () => {
  const safe = [
    'Hey nora can you get a task made for AI guy to post this job to the LimeLight website, due today\nhttps://limelightmarketing.bamboohr.com/careers/67?source=aWQ9MjM%3D',
    'What time estimate should I use: 30 minutes or 1 hour?\nShould it start today and be due today?',
    'Estimate: 30 minutes\nStart: 2026-10-15\nDue: 2026-10-15',
    'Estimate: 1.5 hours', 'Estimate: 30-60 minutes', 'Estimate: 1 to 2 hrs',
    'Estimate: 1h 30m', 'Estimate: 45min', 'Estimate: 2 days',
    'Estimate: 1,500 minutes', 'Estimate: 2 weeks',
    'Estimate: 3h, start 2026-12-28, due 2026-12-29',
  ];
  for (const text of safe) assert.equal(helpers.containsFinancialContent(text), false, text);
});

test('explicit time units never suppress monetary, budget, rate or compensation checks', () => {
  const sensitive = [
    'Estimate: $30 minutes', 'Estimate: 30 dollars per hour', 'Estimate: USD 30 hours',
    'Estimate: 5000', 'Estimate: 5K', 'Estimate of 1,500',
    'Estimate: 30 minutes, cost $50', 'Estimate: 30 minutes at a rate of 150',
    'Estimate: 30 minutes\nBudget: 5000', 'Estimate: 1 hour\nSalary: 80000',
    'Estimate: 30 hours\nOur margin is 31%', 'Compensation: 60000',
    'Estimate: 2 hours plus 5000', 'Budget estimate: 30 hours',
    'Estimate: 3h, start 2026-12-28, fee 250', 'Estimate: 3h, due 2026-12-29, 5000',
    'Estimate: 3h, due 2026-02-31', 'Estimate: 3h, start 2026-12-28, $200',
    'Fee: 200', 'Invoice: 1000', 'Retainer: 2500', 'Revenue: 500000',
  ];
  for (const text of sensitive) assert.equal(helpers.containsFinancialContent(text), true, text);
});

test('financial egress protections remain wired for normal and tool-based Slack delivery', () => {
  const source = readServerSource();
  assert.match(source, /if \(containsFinancialContent\(text\)\) return \{ error: 'Refused/);
  assert.equal((source.match(/if \(!financialApproved && containsFinancialContent\(reply\)\)/g) || []).length, 2);
  assert.match(source, /Task duration estimates with explicit time units/);
});

test('meeting URL normalization handles Recall string and object shapes', () => {
  assert.equal(helpers.normalizeMeetingUrl('https://zoom.us/j/123'), 'https://zoom.us/j/123');
  assert.equal(helpers.normalizeMeetingUrl({ link: 'https://meet.google.com/abc' }), 'https://meet.google.com/abc');
  assert.equal(helpers.normalizeMeetingUrl({ platform: 'zoom', meeting_id: 123 }), 'zoom:123');
  assert.equal(helpers.normalizeMeetingUrl(null), null);
});

test('file names are sanitized and bounded', () => {
  assert.equal(helpers.sanitizeFilename('../../client brief?.pdf'), '.._.._client_brief_.pdf');
  assert.ok(helpers.sanitizeFilename('x'.repeat(200)).length <= 120);
  assert.equal(helpers.sanitizeFilename(''), 'file');
});

test('relative day labels use Central calendar days', () => {
  const now = new Date('2026-07-11T12:00:00.000Z');
  assert.equal(helpers.relativeDayLabel(new Date('2026-07-11T03:00:00.000Z'), now), 'yesterday');
  assert.equal(helpers.relativeDayLabel(new Date('2026-07-11T16:00:00.000Z'), now), 'today');
  assert.equal(helpers.relativeDayLabel(new Date('2026-07-12T16:00:00.000Z'), now), 'tomorrow');
});

test('Recall bot config keeps legacy joins transcription-only without a voice token', () => {
  const config = helpers.buildBotConfig('nora.example.com', 'Nora Test');
  assert.equal(config.bot_name, 'Nora Test');
  assert.deepEqual(config.output_media, {
    camera: { kind: 'webpage', config: { url: 'https://nora.example.com/voice-agent' } },
  });
  assert.equal(config.recording_config.video_separate_png, undefined);
  assert.equal(config.recording_config.transcript.diarization, undefined);
  assert.equal(config.recording_config.include_bot_in_recording, undefined);
  const streaming = config.recording_config.transcript.provider.assembly_ai_v3_streaming;
  assert.equal(streaming.speech_model,'universal-streaming-english');
  assert.ok(streaming.keyterms_prompt.includes('layout'));
  assert.deepEqual(config.recording_config.realtime_endpoints, [{
    type: 'webhook',
    url: 'https://nora.example.com/webhook/transcript',
    events: ['transcript.data'],
  }]);
  assert.equal(config.webhook_url, 'https://nora.example.com/webhook/status');
});

test('Recall bot config enables the secured GPT-Live webpage for new joins', () => {
  const config = helpers.buildBotConfig('nora.example.com', 'Nora Test', 'secret-token');
  assert.deepEqual(config.output_media, {
    camera: { kind: 'webpage', config: {
      url: 'https://nora.example.com/voice-agent?token=secret-token',
    } },
  });
  assert.equal(config.recording_config.transcript.diarization.use_separate_streams_when_available, true);
  assert.deepEqual(config.recording_config.include_bot_in_recording, { audio: true });
  assert.equal(config.recording_config.video_separate_png, undefined);
  assert.deepEqual(config.recording_config.realtime_endpoints[1], {
    type: 'webhook',
    url: 'https://nora.example.com/webhook/chat-control',
    events: ['participant_events.chat_message', 'participant_events.join', 'participant_events.leave',
      'participant_events.update', 'participant_events.speech_on', 'participant_events.speech_off'],
  });
});

test('meeting mute parser accepts only explicit short Nora controls', () => {
  assert.equal(helpers.parseNoraMuteCommand('Nora unmute'), 'unmute');
  assert.equal(helpers.parseNoraMuteCommand('@Nora, mute.'), 'mute');
  assert.equal(helpers.parseNoraMuteCommand('unmute Nora'), 'unmute');
  assert.equal(helpers.parseNoraMuteCommand('Can Nora unmute for this part?'), null);
  assert.equal(helpers.parseNoraMuteCommand('Please tell Nora to mute the recording'), null);
  assert.equal(helpers.parseNoraMuteCommand('unmute'), null);
});

test('meeting voice credentials discard the obsolete voice system and expire bounded sessions', () => {
  const now = Date.parse('2026-09-11T12:00:00.000Z');
  const currentToken = 'a'.repeat(64);
  const expiredToken = 'b'.repeat(64);
  assert.deepEqual(helpers.normalizeMeetingVoiceTokens({
    ['c'.repeat(64)]: 'legacy-bot-id',
    [currentToken]: { bot_id: 'current-bot', created_at: '2026-09-10T12:00:00.000Z' },
    [expiredToken]: { bot_id: 'expired-bot', created_at: '2026-01-01T12:00:00.000Z' },
    malformed: { bot_id: 'bad-token', created_at: '2026-09-10T12:00:00.000Z' },
  }, now), {
    [currentToken]: { bot_id: 'current-bot', created_at: '2026-09-10T12:00:00.000Z' },
  });
});

test('meeting avatar carries only the narrow GPT-Live audio bridge', () => {
  const avatar = fs.readFileSync(path.join(__dirname, '../../meeting-avatar.html'), 'utf8');
  assert.match(avatar, /Nora · AI assistant/);
  assert.match(avatar, /id="avatar"[^>]*>N</);
  assert.match(avatar, /session\.input_audio\.append/);
  assert.match(avatar, /session\.output_audio\.delta/);
  assert.match(avatar, /Voice muted\. Type “Nora unmute” in chat/);
  assert.doesNotMatch(avatar, /screen.?share|participant_events|webhook\/chat/i);
});

test('an admitted Zoom tile recovers from repeated outages and stops on revoked access',t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const sockets=[],elements={retry:{},status:{},avatar:{}};
  const source=fs.readFileSync(path.join(__dirname,'../../meeting-avatar.html'),'utf8').split('<script>').at(-1).split('</script>')[0];
  const load=()=>require('node:vm').runInNewContext(source,{
    document:{getElementById:id=>elements[id]},location:{hash:'#token=test',search:'',host:'local'},
    URLSearchParams,setTimeout,clearTimeout,WebSocket:class{constructor(){sockets.push(this);}close(){}},
    createMeetingPortrait:()=>({silence(){},configure(){},setState(){}})
  });
  const standby=()=>sockets.at(-1).onmessage({data:JSON.stringify({type:'nora.session',standby:true})});
  load();standby();
  for(const seconds of [1,2,4,8,16,30,30]){
    const count=sockets.length;
    sockets.at(-1).onclose({code:1011});
    t.mock.timers.tick(seconds*1000-1);
    assert.equal(sockets.length,count);
    t.mock.timers.tick(1);
    assert.equal(sockets.length,count+1);
  }
  standby();
  assert.match(elements.status.textContent,/Voice muted/);
  for(const code of [4003,4002,4001]){
    load();standby();
    const count=sockets.length;
    sockets.at(-1).onclose({code});
    t.mock.timers.tick(60000);
    assert.equal(sockets.length,count);
  }
});

test('the request-driven prompt preserves Nora concise PM voice', () => {
  const prompt = helpers.buildSystemPrompt({ channel: 'C1', requester: { name: 'John' } }, { conversationText: 'Where are we on launch QA?' });
  assert.match(prompt, /casual, warm, quick/i);
  assert.match(prompt, /project-management assistant/i);
  assert.match(prompt, /Answer the person's question first/i);
  assert.match(prompt, /current provider state/i);
});

test('old project names do not select unscoped local summaries in Slack',()=>{
  const build=helpers.buildSystemPrompt;
  assert.doesNotMatch(build.toString(),/loadProjects\(|projectNeedle/);
  assert.doesNotMatch(build(null,{conversationText:'A task on the previous project'}),/\[Relevant projects\]/);
});

test('only a direct Slack mention invites a social reply without a question or work result', () => {
  const text = 'I got you a special shooter for the Christmas party tomorrow so you can really get in the spirit!';
  const build = (directMention, conversationText = text) => helpers.buildSystemPrompt(null,
    { directMention, conversationText, cacheSplit: true });
  const direct = build(true);
  assert.match(direct.volatile, /explicitly tagged you/);
  assert.match(direct.volatile, /short reply in words, even without a question/);
  assert.match(direct.volatile, /Never turn banter into tools/);
  assert.match(direct.volatile, /bare acknowledgment, a request for no reply/);
  assert.match(direct.volatile, /Emotional expression/);
  assert.doesNotMatch(direct.volatile, /Otherwise return \[silence\]/);
  for (const other of [build(false), build(undefined, '<@UNORA> ' + text), build('true')]) {
    assert.equal(direct.stable, other.stable);
    assert.doesNotMatch(other.volatile, /explicitly tagged you/);
    assert.match(other.volatile, /Otherwise return \[silence\]/);
  }
});

test('run-bound cycle detection covers durable and pre-durability holder forms', () => {
  assert.equal(helpers.isRunBoundCycle({ kind: 'hourly', holder: 'nora-cowork', run_lock_holder: 'run-123' }), true);
  assert.equal(helpers.isRunBoundCycle({ kind: 'fallback_hourly', holder: 'nora-railway-fallback',
    run_lock_holder: 'fallback-run-123' }), true);
  assert.equal(helpers.isRunBoundCycle({ kind: 'hourly', holder: 'nora-cowork' }), true);
  assert.equal(helpers.isRunBoundCycle({ kind: 'hourly', holder: 'manual-review' }), false);
  assert.equal(helpers.isRunBoundCycle({ kind: 'nightly', holder: 'nora-cowork' }), false);
});

test('Slack uses the assessed intent for tool bounds, never the spelling of a greeting',()=>{
  for(const conversational of [true,false]) {
    const policy=helpers.slackConversationPolicy({conversational});
    assert.equal(policy.lightweightSocial,conversational);
    assert.equal(policy.boundedConversation,conversational);
    assert.equal(policy.attachLiveTools,!conversational);
    assert.equal(helpers.slackEmptyReplyFallback('Hi',policy,{sentSlack:true}),'Sent.');
    assert.equal(helpers.slackEmptyReplyFallback('Hi',policy),helpers.slackEmptyReplyFallback('Thanks',policy));
  }
  assert.equal(helpers.slackConversationPolicy().attachLiveTools,true);
});

test('runtime situational affordances stay within the committed sixty-capability bound', () => {
  const inventory = Array.from({ length: 90 }, (_, index) => ({
    name: `tool_${index}`, connection: 'fixture', tool: `tool-${index}`,
  }));
  const meta = Object.fromEntries(inventory.map(item => [item.name, { accessMode: 'read', deferred: false }]));
  const capabilities = helpers.runtimeSituationalCapabilities({
    surface: 'slack', direct: true, financialApproved: false, mcp: { inventory, meta },
  });
  assert.equal(capabilities.length, 60);
  assert.equal(new Set(capabilities.map(item => item.key)).size, capabilities.length);
  const overflow = capabilities.find(item => item.key === 'mcp:overflow');
  assert.ok(overflow);
  assert.match(overflow.label, /additional connected tools/);
  assert.match(overflow.constraints[0], /does not grant access/);
});

test('bounded social turns expose a truthful no-tools affordance frame', () => {
  const capabilities = helpers.runtimeSituationalCapabilities({
    surface: 'slack', direct: true, financialApproved: false, toolsAttached: false,
    mcp: { inventory: [{ name: 'tool_1', connection: 'fixture', tool: 'lookup' }],
      meta: { tool_1: { accessMode: 'read' } } },
  });
  assert.equal(capabilities.length, 8);
  assert.equal(capabilities.some(item => item.key.startsWith('mcp:')), false);
  // Every live tool is withheld, while replying to the current conversation remains available.
  const reply = capabilities.find(item => item.key === 'conversational_reply');
  assert.equal(reply.availability, 'available');
  const withheld = capabilities.filter(value =>
    !['financial_disclosure', 'conversational_reply'].includes(value.key));
  assert.equal(withheld.length, 6);
  for (const item of withheld) {
    assert.equal(item.availability, 'unavailable');
    assert.match(item.constraints.join(' '), /bounded social turn/);
  }
});

test('missing Slack reaction scope is cached and degrades without repeated API failures', async () => {
  helpers.resetSlackReactionCapabilityForTest();
  let calls = 0;
  const post = async () => { calls += 1; return { data: { ok: false, error: 'missing_scope' } }; };
  const first = await helpers.trySlackReaction('D1', '123.45', 'heart', post);
  const second = await helpers.trySlackReaction('D1', '123.46', 'heart', post);
  assert.equal(first.reason, 'missing_scope');
  assert.equal(second.reason, 'missing_scope_cached');
  assert.equal(calls, 1);
  helpers.resetSlackReactionCapabilityForTest();
});

