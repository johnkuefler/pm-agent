'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
require('../helpers/wait-for-test-timeouts')();
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nora-slack-queue-'));
process.env.NORA_DATA_DIR = dataDir;
process.env.NORA_TEST_MODE = '1';
delete process.env.DATABASE_URL;
delete process.env.DATABASE_PUBLIC_URL;

const { __test } = require('../../server');

test.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

test('Slack can queue Nora-owned biweekly work without a Teamwork lookup', async () => {
  let stored;
  const tool = __test.buildNoraQueueTaskTool({
    channel: 'D123', threadTs: '1784638332.688619', user: 'UJOHN',
    now: () => new Date('2026-07-21T18:30:00.000Z'),
    add: task => { stored = task; return 'nora-test-task'; },
  });
  const result = await tool.execute({
    action: 'Finalize the agenda', detail: 'Use the established thread requirements.',
    destination_channel: 'C07PV5G7T2N', interval_weeks: 2, local_time: '09:00',
  });
  assert.equal(result.ok, true);
  assert.equal(result.recurrence, 'every:2:weeks:09:00');
  assert.equal(result.scheduled_for, '2026-08-04T14:00:00.000Z');
  assert.equal(stored.assignee, 'Nora');
  assert.equal(stored.source_channel, 'slack:D123');
  assert.equal(stored.source_thread_ts, '1784638332.688619');
  assert.match(stored.detail, /C07PV5G7T2N/);
});

test('tool loop executes an exact tool call only once', async () => {
  let calls = 0;
  const responses = [
    { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't1', name: 'lookup', input: { query: 'agenda' } }] },
    { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't2', name: 'lookup', input: { query: 'agenda' } }] },
    { stop_reason: 'end_turn', content: [{ type: 'text', text: 'I used the first result.' }] },
  ];
  const result = await __test.runClaudeToolLoop({ messages: [], tools: [{ name: 'lookup' }] }, {}, {
    lookup: async () => { calls++; return { ok: true }; },
  }, 4, { post: async () => ({ data: responses.shift() }) });
  assert.equal(calls, 1);
  assert.equal(result.response.data.content[0].text, 'I used the first result.');
});

test('tool loop caps varied discovery calls by tool name', async () => {
  let calls = 0;
  const responses = [
    { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't4', name: 'find', input: { query: 'one' } }] },
    { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't5', name: 'find', input: { query: 'two' } }] },
    { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't6', name: 'find', input: { query: 'three' } }] },
    { stop_reason: 'end_turn', content: [{ type: 'text', text: 'I could not find a matching project.' }] },
  ];
  await __test.runClaudeToolLoop({ messages: [], tools: [{ name: 'find' }] }, {}, {
    find: async () => { calls++; return []; },
  }, 4, { toolCallLimits: { find: 2 }, post: async () => ({ data: responses.shift() }) });
  assert.equal(calls, 2);
});

test('tool loop actively bounds a stalled provider and returns a terminal fallback shape', async () => {
  const started = Date.now();
  const result = await __test.runClaudeToolLoop({ messages: [] }, {}, {}, 1, {
    deadlineMs: 15,
    providerTimeoutMs: 1000,
    post: async () => new Promise(() => {}),
  });
  assert.equal(result.response.data.stop_reason, 'interactive_deadline');
  assert.deepEqual(result.response.data.content, []);
  assert.ok(Date.now() - started < 250);
});

test('foreground priority aborts a background tool-loop provider request', async () => {
  const controller = new AbortController();
  const pending = __test.runClaudeToolLoop({ messages: [] }, {}, {}, 1, {
    deadlineMs: 5000,
    providerTimeoutMs: 4000,
    signal: controller.signal,
    post: async (_url, _body, { signal }) => new Promise((resolve, reject) => {
      if (signal.aborted) return reject(signal.reason);
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    }),
  });
  const reason = new Error('background work preempted by slack');
  reason.code = 'background_preempted';
  controller.abort(reason);
  await assert.rejects(pending, error =>
    error.code === 'background_preempted' && /preempted by slack/.test(error.message));
});

test('durable background writes flush their selection receipt before the connector starts', async () => {
  let releaseSelection;
  let persistenceCalls = 0;
  let writeCalls = 0;
  const responses = [
    { stop_reason: 'tool_use', content: [
      { type: 'tool_use', id: 'durable-write-1', name: 'write_update', input: {} },
    ] },
    { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Updated.' }] },
  ];
  const pending = __test.runClaudeToolLoop(
    { messages: [], tools: [{ name: 'write_update' }] }, {}, {
      write_update: async () => { writeCalls += 1; return { ok: true }; },
    }, 2, {
      deadlineMs: 5000,
      providerTimeoutMs: 1000,
      toolTimeoutMs: 1000,
      writeStartMinimumMs: 1000,
      writeToolNames: ['write_update'],
      durableWriteReceipts: true,
      persistActionReceipt: async () => {
        persistenceCalls += 1;
        if (persistenceCalls === 1) {
          await new Promise(resolve => { releaseSelection = resolve; });
        }
      },
      origin: { kind: 'railway_hourly', interaction_ref: 'task-write-ahead' },
      post: async () => ({ data: responses.shift() }),
    });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(persistenceCalls, 1);
  assert.equal(writeCalls, 0, 'the remote side effect must wait for durable write-ahead state');
  releaseSelection();
  const result = await pending;
  assert.deepEqual(result.firedTools, ['write_update']);
  assert.equal(writeCalls, 1);
  assert.equal(persistenceCalls, 2, 'the successful outcome must also be durable');
});

test('a timed-out durable write remains uncertain so a restart cannot repeat it', async () => {
  const responses = [
    { stop_reason: 'tool_use', content: [
      { type: 'tool_use', id: 'uncertain-write-1', name: 'deliver_result', input: {} },
    ] },
    { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Could not verify the update.' }] },
  ];
  await __test.runClaudeToolLoop(
    { messages: [], tools: [{ name: 'deliver_result' }] }, {}, {
      deliver_result: async () => {
        const error = new Error('connector timed out after dispatch');
        error.code = 'ETIMEDOUT';
        throw error;
      },
    }, 2, {
      deadlineMs: 5000,
      providerTimeoutMs: 1000,
      toolTimeoutMs: 1000,
      writeStartMinimumMs: 1000,
      writeToolNames: ['deliver_result'],
      durableWriteReceipts: true,
      persistActionReceipt: async () => {},
      origin: { kind: 'railway_hourly', interaction_ref: 'task-uncertain-write' },
      post: async () => ({ data: responses.shift() }),
    });
  const history = __test.nativeTaskExecutionHistory('task-uncertain-write');
  assert.equal(history.succeeded_writes.length, 0);
  assert.equal(history.uncertain_writes.length, 1);
  assert.equal(history.uncertain_writes[0].status, 'selected');
});

test('native Teamwork task reads expose time estimates without inventing values or exposing cost', async t => {
  const env = { TEAMWORK_BASE_URL: process.env.TEAMWORK_BASE_URL, TEAMWORK_API_KEY: process.env.TEAMWORK_API_KEY };
  t.after(() => { for (const [key, value] of Object.entries(env)) {
    if (value == null) delete process.env[key]; else process.env[key] = value;
  } });
  process.env.TEAMWORK_BASE_URL = 'https://teamwork.example.test';
  process.env.TEAMWORK_API_KEY = 'fixture';
  const records = [{ id: 4, estimateMinutes: 15, cost: 1000 }, { id: 5, estimateMinutes: 0 }, { id: 6 }];
  t.mock.method(require('axios'), 'get', async path => ({ data: path.includes('/tasks/4.json')
    ? { task: records[0] } : { tasks: records } }));
  const { tools, executors } = __test.nativeHourlyTaskToolset({ id: 'fixture' }, new Set());
  const field = tools.find(t => t.name === 'teamwork_update_task').input_schema.properties.estimate_minutes;
  assert.equal(field?.type, 'integer');
  const detail = await executors.teamwork_get_task({ task_id: '4' });
  assert.equal(detail.estimate_minutes, 15);
  assert.equal(detail.cost, undefined);
  const tasks = await executors.teamwork_list_tasks({ project_id: '1' });
  assert.deepEqual(tasks.map(task => task.estimate_minutes), [15, 0, undefined]);
  assert.equal(__test.containsFinancialContent('Repeats: Off · Estimate: 20 min'), false);
  assert.equal(__test.containsFinancialContent('Estimate: 20 min at a rate of $120'), true);
});

test('unconfirmed Teamwork completion keeps the scheduled write barrier after a timeout or failed readback', async () => {
  const { setTaskCompletion } = require('../../src/integrations/teamwork-task-update');
  for (const mode of ['timeout','denied-readback']) {
    let writes = 0, calls = 0;
    const name = 'teamwork_complete_task', ref = 'completion-' + mode;
    const execute = setTaskCompletion({
      get: async () => {
        if (writes && mode === 'denied-readback') throw Object.assign(new Error('denied'), { response: { status: 403 } });
        return { task: { id: 4, status: 'new' } };
      },
      send: async () => {
        writes++;
        if (mode === 'timeout') throw Object.assign(new Error('timed out'), { isAxiosError: true, code: 'ETIMEDOUT' });
      },
    }, true);
    await __test.runClaudeToolLoop({ messages: [], tools: [{ name }] }, {}, { [name]: execute }, 2, {
      writeToolNames: [name], durableWriteReceipts: true, persistActionReceipt: async () => {},
      origin: { kind: 'railway_hourly', interaction_ref: ref },
      post: async () => ({ data: calls++ ? { stop_reason: 'end_turn', content: [] } :
        { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: ref, name, input: { task_id: '4' } }] } }),
    });
    assert.equal(writes, 1);
    assert.equal(__test.nativeTaskExecutionHistory(ref).uncertain_writes[0]?.status, 'selected');
  }
});

test('Slack retains a verified Teamwork status receipt when final answer synthesis fails', async () => {
  const { setTaskCompletion } = require('../../src/integrations/teamwork-task-update');
  const { verifiedTaskReply } = require('../../src/surfaces/slack/verified-task-reply');
  for (const complete of [true, false]) {
    let calls = 0, changed = false;
    const ids = [], results = new Map();
    const name = complete ? 'teamwork_complete_task' : 'teamwork_reopen_task';
    const execute = setTaskCompletion({
      get: async () => ({ task: { id: 4, name: 'Draft brief', status: changed === complete ? 'completed' : 'active' } }),
      send: async () => { changed = true; },
    }, complete);
    await assert.rejects(__test.runClaudeToolLoop({ messages: [], tools: [{ name }] }, {}, { [name]: execute }, 2, {
      writeToolNames: [name], executionIds: ids, onTaskResult: (id, name, result) => results.set(id, { name, result }),
      origin: { kind: 'slack', channel: 'D1', requester: 'U1' },
      post: async () => {
        if (calls++) throw new Error('final answer unavailable');
        return { data: { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: name, name, input: { task_id: '4' } }] } };
      },
    }), /final answer unavailable/);
    const reply = verifiedTaskReply(__test.operationStore.actionExecutionsById(ids), results);
    assert.match(reply, complete ? /completed/i : /reopened/i);
    assert.match(reply, /\/app\/tasks\/4\|Draft brief>\.$/);
  }
});

test('tool loop preserves completed tool evidence when a follow-up provider call times out', async () => {
  let calls = 0;
  const result = await __test.runClaudeToolLoop({ messages: [], tools: [{ name: 'lookup' }] }, {}, {
    lookup: async () => ({ found: true }),
  }, 2, {
    deadlineMs: 20,
    providerTimeoutMs: 1000,
    post: async () => {
      calls += 1;
      if (calls === 1) return { data: { stop_reason: 'tool_use',
        content: [{ type: 'tool_use', id: 'bounded-tool', name: 'lookup', input: {} }] } };
      return new Promise(() => {});
    },
  });
  assert.deepEqual(result.firedTools, ['lookup']);
  assert.equal(result.response.data.stop_reason, 'tool_use');
});

test('tool loop bounds a stalled read tool and preserves time for a final answer', async () => {
  let providerCalls = 0;
  const started = Date.now();
  const result = await __test.runClaudeToolLoop({ messages: [], tools: [{ name: 'slow_read' }] }, {}, {
    slow_read: async (_args, { signal }) => new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    }),
  }, 2, {
    // Leave enough wall-clock slack for this assertion to remain deterministic when the broader
    // suite is exercising persistence and projections in parallel.
    deadlineMs: 250,
    providerTimeoutMs: 60,
    toolTimeoutMs: 40,
    post: async () => {
      providerCalls += 1;
      return providerCalls === 1
        ? { data: { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'slow', name: 'slow_read', input: {} }] } }
        : { data: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'The live lookup timed out, so I could not verify it.' }] } };
    },
  });
  assert.equal(providerCalls, 2);
  assert.deepEqual(result.firedTools, []);
  assert.equal(result.response.data.content[0].text, 'The live lookup timed out, so I could not verify it.');
  assert.ok(Date.now() - started < 500);
});

test('tool loop does not start a write without a safe completion window', async () => {
  let writes = 0;
  let providerCalls = 0;
  const result = await __test.runClaudeToolLoop({ messages: [], tools: [{ name: 'write_task' }] }, {}, {
    write_task: async () => { writes += 1; return { ok: true }; },
  }, 2, {
    deadlineMs: 40,
    providerTimeoutMs: 20,
    writeStartMinimumMs: 1000,
    writeToolNames: ['write_task'],
    post: async () => {
      providerCalls += 1;
      return providerCalls === 1
        ? { data: { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'write', name: 'write_task', input: {} }] } }
        : { data: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'I did not start that change because the live window closed.' }] } };
    },
  });
  assert.equal(writes, 0);
  assert.deepEqual(result.firedTools, []);
  assert.equal(result.response.data.content[0].text, 'I did not start that change because the live window closed.');
});

test('tool loop does not report an executor error result as a completed tool', async () => {
  let providerCalls = 0;
  const result = await __test.runClaudeToolLoop({ messages: [], tools: [{ name: 'write_task' }] }, {}, {
    write_task: async () => ({ error: 'connector refused the write' }),
  }, 2, {
    deadlineMs: 5000,
    providerTimeoutMs: 1000,
    writeStartMinimumMs: 1000,
    writeToolNames: ['write_task'],
    post: async () => {
      providerCalls += 1;
      return providerCalls === 1
        ? { data: { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'failed-write', name: 'write_task', input: {} }] } }
        : { data: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'The connector refused the change.' }] } };
    },
  });
  assert.deepEqual(result.firedTools, []);
});
