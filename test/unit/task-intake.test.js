'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createVerifiedTaskTool, validateTaskSchedule, resolveTaskRequester } = require('../../src/integrations/teamwork-task-request');
const { buildTaskIntake, taskDetailContinuation, pendingTaskDetails, taskRequestBindings } = require('../../src/surfaces/slack/task-intake');
const { createTeamworkPlanningTools } = require('../../src/integrations/teamwork-planning-tools');
const { readServerSource } = require('../helpers/server-source');

const args = { project_id: '10', tasklist_id: '20', name: 'Fix mobile nav', assignee_ids: ['30'],
  start_date: '2026-10-12', due_date: '2026-10-13', estimate_minutes: 120 };
const identity = { id: 'U1', name: 'Sam Smith', email: 'sam@example.test', fullMember: true };
function fixture() {
  const markers = {};
  const state = { writes: [], task: null, project: { id: 10, name: 'KCBR', status: 'active' },
    list: { id: 20, name: 'Build', projectId: 10, status: 'new', complete: false },
    people: [{ id: 30, firstName: 'Sam', lastName: 'Smith', email: 'sam@example.test' }] };
  const get = async path => {
    if (path.includes('/people.json')) return { people: state.people };
    if (path.includes('/projects/10.json')) return { project: state.project };
    if (path === '/tasklists/20.json') return { 'todo-list': state.list };
    if (path.includes('/tasks/40.json')) return { task: state.task };
    throw new Error('Unexpected read: ' + path);
  };
  const send = async (method, path, body) => {
    state.writes.push({ method, path, body });
    if (state.writeError) throw new Error(state.writeError);
    const t = body.task;
    state.task = { id: 40, name: t.name, tasklist: { id: t.tasklistId },
      assignees: t.assignees.userIds.map(id => ({ id, type: 'users' })),
      startDate: t.startAt, dueDate: t.dueAt, estimateMinutes: t.estimatedMinutes,
      ...state.readbackOverride };
    return { task: { id: 40 } };
  };
  const deps = { channel: 'C1', thread: 'T1', user: 'U1', identity, get, send,
    loadMarkers: () => markers, mutateMarkers: async fn => ({ result: fn(markers) }) };
  const intake = () => buildTaskIntake(deps);
  const tool = name => intake().tools.find(t => t.definition.name === name);
  return { state, markers, deps, get, send, intake, tool };
}

test('required schedule fields are enforced before any provider access', async () => {
  for (const field of ['start_date', 'due_date', 'estimate_minutes']) {
    const f = fixture();
    const incomplete = { ...args }; delete incomplete[field];
    await assert.rejects(f.tool('teamwork_create_task').execute(incomplete), /required/);
    assert.equal(f.state.writes.length, 0);
  }
  for (const invalid of [{ start_date: '2026-02-30' }, { due_date: 'tomorrow' },
    { due_date: '2026-10-11' }, { estimate_minutes: 0 }, { estimate_minutes: -1 },
    { estimate_minutes: 1.5 }, { estimate_minutes: '120' }]) {
    assert.throws(() => validateTaskSchedule({ ...args, ...invalid }));
  }
  assert.deepEqual(validateTaskSchedule({ ...args, due_date: args.start_date }),
    { start_date: args.start_date, due_date: args.start_date, estimate_minutes: 120 });
});

test('creation writes Teamwork v3 field names and verifies every required value', async () => {
  const f = fixture();
  const result = await f.tool('teamwork_create_task').execute(args);
  assert.equal(result.verified, true);
  assert.equal(result.task_id, '40');
  assert.equal(result.project, 'KCBR');
  assert.equal(result.tasklist, 'Build');
  assert.equal(result.estimate_minutes, 120);
  assert.deepEqual(f.state.writes[0].body.task, { tasklistId: 20, name: args.name,
    description: '', startAt: args.start_date, dueAt: args.due_date, estimatedMinutes: 120,
    assignees: { userIds: [30] } });
});

test('directory email conflicts, deactivated people and duplicate matches on short pages block self-assignment', async () => {
  const f = fixture();
  const [sam] = f.state.people;
  for (const change of [{ email: 'another@example.test' }, { deletedAt: '2026-12-01' }, { isActive: false }]) {
    f.state.people = [{ ...sam, ...change }];
    assert.ok((await f.tool('teamwork_create_task').execute({ ...args, assignee_ids: undefined })).error);
    assert.equal(f.state.writes.length, 0);
  }
  let pages = 0;
  const result = await resolveTaskRequester(async () => ({
    people: [{ ...sam, id: ++pages }], meta: { page: { hasMore: pages === 1 } },
  }), identity);
  assert.equal(pages, 2);
  assert.match(result.error, /ambiguous/);
});

test('wrong project/list, archived project and completed list refuse creation', async () => {
  for (const change of [f => { f.state.list.projectId = 99; },
    f => { f.state.project.status = 'archived'; }, f => { f.state.list.complete = true; },
    f => { f.state.list.project = { id: 99 }; }, f => { f.state.list.completed = 'true'; }, f => { f.state.list.userPermissions = { canAddTasks: false }; },
    f => { f.state.list.deletedAt = '2026-12-01'; }]) {
    const f = fixture(); change(f);
    assert.match((await f.tool('teamwork_create_task').execute(args)).error, /destination/);
    assert.equal(f.state.writes.length, 0);
  }
});

test('readback drift returns the created ID without a success claim or duplicate on retry', async () => {
  for (const override of [{ startDate: null }, { dueDate: '2026-11-12' },
    { estimateMinutes: 0 }, { projectId: 99 }, { assignees: [{ id: 30 }, { id: 55, type: 'teams' }] },
    { assignees: [] }, { tasklist: { id: 99 } }, { tasklistId: 99 }, { name: 'Different' }]) {
    const f = fixture(); f.state.readbackOverride = override;
    const result = await f.tool('teamwork_create_task').execute(args);
    assert.match(result.error, /readback differs/);
    assert.equal(result.task_id, '40');
    assert.equal(result.uncertain_write, true);
    await f.tool('teamwork_create_task').execute(args);
    assert.equal(f.state.writes.length, 1);
  }
});

test('creation receipts survive a new intake instance and reject changed retry fields', async () => {
  const f = fixture();
  await f.tool('teamwork_create_task').execute(args);
  const retry = await f.tool('teamwork_create_task').execute(args);
  assert.equal(retry.already_created, true);
  assert.equal(retry.verified, true);
  assert.match((await f.tool('teamwork_create_task').execute({ ...args, estimate_minutes: 60 })).error, /different fields/);
  assert.equal(f.state.writes.length, 1);
});

test('simultaneous requests share a creation claim and do not issue duplicate writes', async () => {
  const f = fixture();
  const results = await Promise.all(Array.from({ length: 10 }, () => f.tool('teamwork_create_task').execute(args)));
  assert.equal(results.filter(r => r.verified).length, 1);
  assert.equal(results.filter(r => r.error?.includes('uncertain')).length, 9);
  assert.equal(f.state.writes.length, 1);
});

test('changed descriptions cannot silently reuse a previous creation receipt', async () => {
  const f = fixture();
  const submit = description => f.tool('teamwork_create_task').execute({ ...args, description });
  assert.equal((await submit('First description')).verified, true);
  assert.equal((await submit('First description')).already_created, true);
  assert.match((await submit('Changed description')).error, /different fields/);
  assert.doesNotMatch(JSON.stringify(f.markers), /First description/);
  assert.equal(f.state.writes.length, 1);
});

test('ambiguous network outcome cannot issue a second create', async () => {
  const f = fixture(); f.state.writeError = 'Network timeout';
  await assert.rejects(f.tool('teamwork_create_task').execute(args), /timeout/);
  assert.match((await f.tool('teamwork_create_task').execute(args)).error, /uncertain/);
  assert.equal(f.state.writes.length, 1);
});

test('failed durable claim prevents the external write', async () => {
  const f = fixture();
  f.deps.mutateMarkers = async () => { throw new Error('storage unavailable'); };
  await assert.rejects(f.tool('teamwork_create_task').execute(args), /storage unavailable/);
  assert.equal(f.state.writes.length, 0);
});

test('for me resolves exact email, falls back to unique full name, never a fuzzy first name', async () => {
  const f = fixture();
  f.state.people.push({ id: 31, firstName: 'Sam', lastName: 'Smith', email: 'other@example.test' });
  assert.equal((await resolveTaskRequester(f.get, identity)).person_id, '30');
  assert.match((await resolveTaskRequester(f.get, { ...identity, email: null })).error, /ambiguous/);
  f.state.people.pop();
  assert.equal((await resolveTaskRequester(f.get, { ...identity, email: null })).person_id, '30');
  assert.ok((await resolveTaskRequester(f.get, { ...identity, email: null, name: 'Sam' })).error);
  assert.ok((await resolveTaskRequester(f.get, { ...identity, isBot: true })).error);
  const { assignee_ids, ...self } = args;
  assert.equal((await f.tool('teamwork_create_task').execute(self)).verified, true);
});

test('saved clarification survives restart and accepts short owner replies only', async () => {
  const f = fixture();
  await f.tool('nora_task_details').execute({ action: 'ask', draft: 'Fix mobile nav, KCBR build, estimate missing', question: 'Estimate, start and due date?' });
  assert.match(f.intake().prompt, /estimate missing/);
  const event = { type: 'message', channel: 'C1', thread_ts: 'T1', user: 'U1' };
  for (const text of ['yes', '2h', 'Friday', 'the second one', 'cancel']) {
    assert.equal(taskDetailContinuation({ ...event, text }, f.markers, 'UBOT'), true);
  }
  for (const override of [{ user: 'U2' }, { channel: 'C2' }, { thread_ts: 'T2' },
    { subtype: 'message_changed' }, { bot_id: 'B1' }, { text: '<@UBOT> yes' }]) {
    assert.equal(taskDetailContinuation({ ...event, text: 'yes', ...override }, f.markers, 'UBOT'), false);
  }
  assert.equal(pendingTaskDetails(f.markers, 'C1', 'T1', 'U1', Date.now() + 8 * 86400000), null);
  await f.tool('nora_task_details').execute({ action: 'cancel' });
  assert.equal(taskDetailContinuation(event, f.markers, 'UBOT'), false);
});

test('verified completion closes only the requesting persons pending draft', async () => {
  const f = fixture();
  await f.tool('nora_task_details').execute({ action: 'ask', draft: 'Fix nav', question: 'When?' });
  f.markers['task-intake:C1:T1:U2'] = { status: 'pending', expires_at: new Date(Date.now() + 86400000).toISOString() };
  await f.tool('teamwork_create_task').execute(args);
  assert.equal(pendingTaskDetails(f.markers, 'C1', 'T1', 'U1'), null);
  assert.ok(pendingTaskDetails(f.markers, 'C1', 'T1', 'U2'));
});

test('intake wiring bypasses both follow-up gates and keeps receipt-aware creation', () => {
  const source = readServerSource();
  assert.match(source, /if \(taskDetailContinuation\(event, loadMarkers\(\), noraBotUserId\)\) return true/);
  assert.match(source, /!isDM && !isMention && !taskDetailContinuation/);
  assert.match(source, /toolExecutors\[t.definition.name\] = t.execute/);
  assert.match(source, /thread: isDM \? null : threadTs/);
});

test('batch plan cannot bypass required task schedule fields', async () => {
  let touchedProvider = false;
  const tool = createTeamworkPlanningTools({ get: async () => { touchedProvider = true; },
    send: async () => { touchedProvider = true; }, ymd: s => s?.replace(/-/g, '') })
    .find(t => t.definition.name === 'teamwork_apply_project_plan');
  for (const field of ['estimate_minutes', 'start_date', 'due_date']) {
    const task = { ...args }; delete task[field];
    await assert.rejects(tool.execute({ project_id: '10', tasklists: [{ name: 'Build', tasks: [task] }] }), /required/);
  }
  assert.equal(touchedProvider, false);
});

test('alternate Teamwork creates and direct time edits cannot bypass review or affect other connectors', () => {
  const inventory = [
    { name: 'mcp1', connection: 'Teamwork', tool: 'twprojects-create_task' },
    { name: 'mcp2', connection: 'Teamwork', tool: 'twprojects-create_tasks' },
    { name: 'mcp3', connection: 'Teamwork', tool: 'twprojects-list_tasks' },
    { name: 'mcp4', connection: 'Other', tool: 'create_task' },
    { name: 'mcp5', connection: 'Teamwork', tool: 'twprojects-move_timelogs' },
    { name: 'mcp6', connection: 'Teamwork', tool: 'twprojects-update_timelog' },
    { name: 'mcp7', connection: 'Teamwork', tool: 'twprojects-set_timelogs_billable' },
  ];
  const bindings = { inventory, claudeTools: inventory.map(t => ({ name: t.name })),
    executors: Object.fromEntries(inventory.map(t => [t.name, () => {}])),
    meta: Object.fromEntries(inventory.map(t => [t.name, { toolName: t.tool }])) };
  const result = taskRequestBindings(bindings);
  assert.deepEqual(result.claudeTools.map(t => t.name), ['mcp3', 'mcp4']);
  assert.deepEqual(Object.keys(result.executors), ['mcp3', 'mcp4']);
  assert.deepEqual(Object.keys(result.meta), ['mcp3', 'mcp4']);
  assert.equal(bindings.inventory.length, 7);
});

test('task schedule updates validate dates and report only values read back from Teamwork', async () => {
  const { updateTeamworkTask } = require('../../src/integrations/teamwork-task-update');
  const before = { id: 40, name: 'Review', startDate: '2026-12-07', dueDate: '2026-12-09', priority: 'low' };
  let after = before, writes = 0, reads = 0;
  const update = updateTeamworkTask({ get: async () => ({ task: ++reads % 2 ? before : after }),
    send: async (_method, _path, data) => { writes++; assert.equal(data['todo-item']['start-date'], '20261208'); } });
  for (const input of [{ start_date: '2026-12-15' }, { due_date: '2026-12-01' }, { start_date: '2026-02-31' }, { progress: 101 }]) {
    reads = 0;
    assert.ok((await update({ task_id: '40', ...input })).error);
  }
  assert.equal(writes, 0);
  const input = { task_id: '40', start_date: '2026-12-08', due_date: '2026-12-10', priority: 'high' };
  reads = 0;
  assert.match((await update(input)).error, /not all be verified/);
  after = { ...before, startDate: input.start_date, dueDate: input.due_date, priority: 'high' };
  const result = await update(input);
  assert.equal(result.verified, true);
  assert.equal(result.start_date, '2026-12-08');
  assert.equal(result.due_date, '2026-12-10');
});

test('task confirmation requires an audited successful matching write and verified fields', () => {
  const { verifiedTaskReply } = require('../../src/surfaces/slack/verified-task-reply');
  const e = { id: 'a', tool_name: 'teamwork_create_task', access_mode: 'write', status: 'succeeded', audit: { complete_chain_verified: true } };
  const rows = new Map([['a', {name:e.tool_name, result: {verified:true, task_id:'4', name:'Review', start_date:'2026-12-07',
    due_date:'2026-12-09', assignee_names:['Jane'], url:'https://example.test/app/tasks/4'} }]]);
  assert.match(verifiedTaskReply([e],rows), /I created <https:\/\/example.test\/app\/tasks\/4\|Review>\.\nAssigned to Jane · Starts Dec 7, 2026 · Due Dec 9, 2026/);
  assert.equal(verifiedTaskReply([{...e,status:'failed'}],rows), null);
  assert.equal(verifiedTaskReply([e,e],rows), null);
  assert.equal(verifiedTaskReply([{...e,audit:{}}],rows), null);
  const second = {...e,id:'b'};
  rows.set('b',{name:e.tool_name,result:{...rows.get('a').result,task_id:'5',name:'Design',
    project:'Dev Support Retainer',tasklist:'Current Sprint',url:'https://example.test/app/tasks/5'}});
  assert.match(verifiedTaskReply([e,second],rows), /tasks\/4[\s\S]*tasks\/5\|Design>\.\nDev Support Retainer \/ Current Sprint\nAssigned to Jane · Starts Dec 7/);
  const partial = verifiedTaskReply([e,{...second,status:'failed'}],rows);
  assert.match(partial,/tasks\/4[\s\S]+could not verify 1/);
  assert.doesNotMatch(partial,/tasks\/5/);
  rows.get('b').result.verified = false;
  rows.get('b').result.mismatch = ['start date','assignees'];
  const uncertain = verifiedTaskReply([{...second,status:'failed'}],rows);
  assert.match(uncertain,/couldn’t verify start date, assignees[\s\S]*tasks\/5/);
  assert.doesNotMatch(uncertain,/Design|Created/);
});

test('recover a transient readback without repeating a create and check requested priority', async () => {
  const f = fixture();
  const get = f.deps.get;
  let attempts = 0;
  f.deps.get = async path => {
    if (path.includes('tasks/40') && !attempts++) throw new Error('Socket error');
    return get(path);
  };
  const result = await f.tool('teamwork_create_task').execute(args);
  assert.equal(result.verified,true);
  assert.equal(f.state.writes.length,1);
  assert.equal(attempts,2);
  const other = fixture();
  other.state.readbackOverride = {priority:'low'};
  assert.match((await other.tool('teamwork_create_task').execute({...args,priority:'high'})).error,/readback differs/);
});

test('every nonempty combination of task fields is checked against an independent readback', async () => {
  const { updateTeamworkTask } = require('../../src/integrations/teamwork-task-update');
  const fields = [
    ['name', 'Renamed', 'name'], ['start_date', '2026-12-08', 'startDate'],
    ['due_date', '2026-12-11', 'dueDate'], ['priority', 'high', 'priority'],
    ['progress', 50, 'progress'], ['assignee_ids', ['9'], 'assignees'],
  ];
  const before = { id: 4, name: 'Initial', startDate: '2026-12-07', dueDate: '2026-12-09', priority: 'low',
    progress: 0, assignees: [{ type: 'users', id: 1 }] };
  for (let mask = 1; mask < 2 ** fields.length; mask++) {
    const selected = fields.filter((_, i) => mask & (1 << i));
    const args = Object.fromEntries(selected.map(([key, value]) => [key, value]));
    const after = { ...before };
    for (const [key, value, property] of selected) after[property] = key === 'assignee_ids' ? [{ type: 'users', id: 9 }] : value;
    for (const mismatch of [false, true]) {
      let read = 0, writes = 0;
      const result = await updateTeamworkTask({ get: async () => ({ task: read++ === 0 ? before : (mismatch ? before : after) }),
        send: async (_method, _path, { 'todo-item': patch }) => {
          assert.equal(Object.keys(patch).length, selected.length);
          writes++;
        } })({ task_id: '4', ...args });
      assert.equal(writes, 1);
      assert.equal(result.verified === true, !mismatch, 'field mask ' + mask);
      assert.equal(result.uncertain_write === true, mismatch);
    }
  }
});

test('DM task-title lookup filters provider results by verified requester and matching name', async () => {
  const { findMyTasksByName } = require('../../src/integrations/teamwork-task-search');
  const tool = findMyTasksByName(async path => {
    if (path.includes('/people.json')) return { people: [{ id: 30, email: identity.email }] };
    assert.match(path, /responsiblePartyIds=30/);
    return { tasks: [{ id: 1, name: 'Review notes', assignees: [{ id: 30, type:'users' }], parentTaskId: 9 },
      { id: 2, name: 'Review notes', assignees: [{ id: 40 }] },
      { id: 3, name: 'Send unrelated file', assignees: [{ id: 30 }] }] };
  }, identity);
  const result = await tool.execute({ title: 'review notes' });
  assert.deepEqual(result.matches.map(t => [t.task_id,t.parent_task_id]), [[1,9]]);
});

test('turning off repeats verifies a cleared Teamwork sequence and never edits a parent implicitly', async () => {
  const { updateTeamworkTask } = require('../../src/integrations/teamwork-task-update');
  const { verifiedTaskReply } = require('../../src/surfaces/slack/verified-task-reply');
  const recurring = { id: 4, name: 'Review', sequenceId: 90, sequence: { id: 90 } };
  const cleared = { ...recurring, sequenceId: null, sequence: null };
  async function run(before, after, args) {
    const calls = []; let reads = 0;
    const update = updateTeamworkTask({get: async () => ({ task: reads++ ? after : before }),
      send: async (...call) => { calls.push(call); }});
    const result = await update({ task_id:'4', repeating:false, ...args });
    return { calls, result };
  }
  const success = await run(recurring, cleared);
  assert.deepEqual(success.calls[0].slice(0,3), ['patch','/projects/api/v3/tasks/4.json',{ task:{repeatOptions:{frequency:null}} }]);
  assert.equal(success.result.repeating, false);
  const e = {id:'r',tool_name:'teamwork_update_task',access_mode:'write',status:'succeeded',audit:{complete_chain_verified:true}};
  assert.match(verifiedTaskReply([e], new Map([['r',{name:e.tool_name,result:success.result}]])), /No longer repeats/);
  for (const after of [recurring, {id:4}, {...cleared,sequence:{id:90}}, {...cleared,id:5}]) {
    assert.ok((await run(recurring,after)).result.error);
  }
  assert.equal((await run(cleared,cleared)).calls.length, 0);
  for (const before of [{id:4}, {...cleared,parentTaskId:9}]) {
    const attempt = await run(before,cleared);
    assert.ok(attempt.result.error); assert.equal(attempt.calls.length,0);
  }
  assert.equal((await run(recurring,cleared,{repeating:true})).calls.length,0);
  const combined = await run(recurring,{...cleared,priority:'high'},{priority:'high'});
  assert.equal(combined.calls.length,1);
  assert.deepEqual(combined.calls[0][2].task, {priority:'high',repeatOptions:{frequency:null}});
});

test('adds a specified repeat rule, verifies its exact cadence and retries without another write', async () => {
  const rules = require('../../src/integrations/teamwork-repeat-schedule');
  const { updateTeamworkTask } = require('../../src/integrations/teamwork-task-update');
  const task = {id:4, name:'Review', dueDate:'2026-12-11', sequenceId:null, sequence:null};
  const rule = { frequency:'selectedDays', selectedDays:['monday','friday'], endsAt:'2027-01-04' };
  const saved = {task:{...task,sequenceId:9},included:{taskSequences:{9:{
    id:9, frequency:'selecteddays', selectedWeekDays:['friday','monday'], endDate:'2027-01-04T00:00:00Z'
  }}}};
  const calls = []; let record = {task};
  const update = updateTeamworkTask({get:async () => record, send:async (...args) => {calls.push(args);record=saved;}});
  const input = {task_id:'4', repeat_schedule:rule};
  assert.equal((await update(input)).verified,true);
  assert.deepEqual((await update(input)).repeat_schedule,rule);
  assert.equal(calls.length,1);
  assert.deepEqual(calls[0][2],{task:{repeatOptions:rule}});
  assert.ok((await update({...input, repeat_schedule:{frequency:'weekly'}})).error);
  assert.equal(calls.length,1);
  for (const invalid of [{frequency:'maybe'}, {frequency:'selectedDays'}, {frequency:'weekly',duration:3},
    {frequency:'monthly',endsAt:'2026-02-31'}, {frequency:'everyXDays',duration:0}]) assert.throws(() => rules.normalize(invalid));
  const monthly = rules.normalize({frequency:'monthly'});
  assert.equal(monthly.monthlyRepeatType,'monthDay');
  assert.equal(rules.saved(saved.task,{}),undefined);
  assert.equal(rules.matches(rule,{...rule,endsAt:'2027-01-05'}),false);
  for (const before of [{...task,dueDate:null},{...task,parentTaskId:40}]) {
    record={task:before}; assert.ok((await update(input)).error);
  }
  assert.equal(calls.length,1);
});

test('Slack shows only the requested edit, keeps links intact and never substitutes a numerical assignee',()=>{
  const {verifiedTaskReply}=require('../../src/surfaces/slack/verified-task-reply');
  const {formatSlackMessagePayload}=require('../../src/surfaces/slack/table-format');
  const e={id:'e',tool_name:'teamwork_update_task',access_mode:'write',status:'succeeded',audit:{complete_chain_verified:true}};
  const result={verified:true,task_id:'4',name:'Proof | <@U1> & QA',url:'https://example.test/app/tasks/4',
    progress:0,due_date:'2027-01-03',priority:'high',assignee_names:['Teamwork user 999999'],changed:['due_date']};
  const render=()=>formatSlackMessagePayload(verifiedTaskReply([e],new Map([['e',{name:e.tool_name,result}]]))).text;
  assert.match(render(),/^I updated <https:\/\/example\.test\/app\/tasks\/4\|Proof [^<>|]+QA>\.\nDue Jan 3, 2027$/);
  assert.doesNotMatch(render(),/priority|0%|<@|999999/i);
  result.changed=['assignee_ids','progress'];
  assert.match(render(),/Assignment confirmed · 0% complete$/);
  assert.doesNotMatch(render(),/priority|Due|999999/i);
});
