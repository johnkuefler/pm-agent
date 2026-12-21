'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { updateTeamworkTask, setTaskCompletion } = require('../../src/integrations/teamwork-task-update');
const schedules = require('../../src/integrations/teamwork-repeat-schedule');
const { sharedTask } = require('../../src/integrations/teamwork-visibility');

test('shared records require consistent list and project attribution', () => {
  const task = { isPrivate: false, tasklistId: 10, projectId: 20 };
  const list = { isPrivate: false, id: 10, projectId: 20 };
  const allowed = (a,b) => sharedTask({ ...task, ...a }, { 10: { ...list, ...b } }, 20);
  assert.equal(allowed({},{}), true);
  for (const override of [{ tasklist: { id: 11 } }, { project: { id: 21 } }, { tasklist: { meta: { projectId: 22 } } }]) {
    assert.equal(allowed(override, {}), false);
  }
  for (const override of [{ id: 11 }, { project: { id: 21 } }]) assert.equal(allowed({}, override), false);
});

test('edits reject unavailable tasks, denied edits and invalid IDs before writing', async () => {
  for (const record of [{ deletedAt: '2026-12-04' }, { isArchived: true }, { userPermissions: { canEdit: false } }]) {
    const update = updateTeamworkTask({ get: async () => ({ task: { id: 4, ...record } }), send: assert.fail });
    assert.ok((await update({ task_id: '4', name: 'Renamed' })).error);
  }
  const update = updateTeamworkTask({ get: async () => ({ task: { id: 4 } }), send: assert.fail });
  for (const args of [{ name: '  ' }, { assignee_ids: ['9007199254740993'] }, { assignee_ids: ['0'] }])
    assert.ok((await update({ task_id: '4', ...args })).error);
});

test('unknown progress or incomplete assignee data cannot confirm a requested reset', async () => {
  for (const [args, fields] of [[{ progress: 0 }, { progress: null }], [{ assignee_ids: [] }, {}],
    [{ assignee_ids: [] }, { assignees: [{ type: 'teams', id: 99 }] }]]) {
    const update = updateTeamworkTask({ get: async () => ({ task: { id: 4, ...fields } }), send: async () => ({}) });
    assert.equal((await update({ task_id: '4', ...args })).verified, false);
  }
});

test('effort combines with repeat removal and other edits in one verified PATCH', async () => {
  const before = { id: 4, name: 'Review', estimateMinutes: 15, sequenceId: 8 };
  let task = before;
  const calls = [];
  const update = updateTeamworkTask({
    get: async () => ({ task }),
    send: async (method, path, body) => {
      calls.push({ method, path, body });
      task = { ...task, sequenceId: null, estimateMinutes: body.task.estimatedMinutes,
        dueDate: body.task.dueAt, priority: body.task.priority };
    },
  });
  const result = await update({ task_id: '4', estimate_minutes: 20, repeating: false, due_date: '2027-01-04', priority: 'high' });
  assert.deepEqual(calls, [{ method: 'patch', path: '/projects/api/v3/tasks/4.json',
    body: { task: { estimatedMinutes: 20, repeatOptions: { frequency: null }, dueAt: '2027-01-04', priority: 'high' } } }]);
  assert.equal(result.verified, true);
  assert.equal(result.estimate_minutes, 20);
  assert.equal(result.repeating, false);
  const { verifiedTaskReply } = require('../../src/surfaces/slack/verified-task-reply');
  const e = { id: 'receipt', access_mode: 'write', status: 'succeeded', tool_name: 'teamwork_update_task',
    audit: { complete_chain_verified: true } };
  const reply = verifiedTaskReply([e], new Map([[e.id, { name: e.tool_name, result }]]));
  assert.match(reply, /Due Jan 4, 2027.*high priority.*No longer repeats.*20 min estimated/);
});

test('effort-only edits leave the current repeat schedule untouched and reconcile timeouts by reading', async () => {
  for (const applied of [true, false]) {
    const writes = [];
    const update = updateTeamworkTask({
      get: async () => ({ task: { id: 4, sequenceId: 99, estimateMinutes: writes.length && applied ? 20 : 15 } }),
      send: async (method, path, body) => {
        writes.push(body);
        throw Object.assign(new Error('Timed out'), { code: 'ETIMEDOUT', isAxiosError: true });
      },
    });
    const result = await update({ task_id: '4', estimate_minutes: 20 });
    assert.deepEqual(writes, [{ task: { estimatedMinutes: 20 } }]);
    assert.equal(result.verified, applied);
    if (!applied) assert.equal(result.uncertain_write, true);
  }
});

test('a stale estimate is re-read and a repeat of the verified request needs no second write', async () => {
  let writes = 0, reads = 0;
  const update = updateTeamworkTask({
    get: async () => ({ task: { id: 4, estimateMinutes: ++reads > 2 ? 20 : 15, sequenceId: null } }),
    send: async (_, path, body) => { writes++; assert.deepEqual(body, { task: { estimatedMinutes: 20 } }); },
  });
  const request = { task_id: '4', estimate_minutes: 20, repeating: false };
  assert.equal((await update(request)).verified, true);
  assert.equal((await update(request)).verified, true);
  assert.equal(writes, 1);
});

test('invalid estimates reject the whole request before access and a missing readback cannot confirm success', async () => {
  for (const estimate_minutes of [null, false, 0, -1, 1.5, 100001, '20']) {
    const update = updateTeamworkTask({ get: assert.fail, send: assert.fail });
    assert.ok((await update({ task_id: '4', repeating: false, estimate_minutes })).error);
  }
  let writes = 0;
  const update = updateTeamworkTask({
    get: async () => ({ task: writes ? { id: 4, sequenceId: null } : { id: 4, sequenceId: 3, estimateMinutes: 15 } }),
    send: async () => { writes++; },
  });
  const result = await update({ task_id: '4', repeating: false, estimate_minutes: 20 });
  assert.equal(result.verified, false);
  assert.equal(result.uncertain_write, true);
  assert.equal(writes, 1);
});

test('every supported cadence can be added, verified, retried and removed without duplicating the series', async () => {
  for (const frequency of schedules.schema.properties.frequency.enum) {
    const rule = { frequency, endsAt: '2028-11-13' };
    if (frequency === 'selectedDays') rule.selectedDays = ['tuesday','friday'];
    if (frequency.startsWith('everyX')) rule.duration = 3;
    const writes = [];
    let sequence = null;
    const update = updateTeamworkTask({
      get: async () => ({ task: { id: 4, dueDate: '2027-05-10', sequenceId: sequence && 6 },
        included: { taskSequences: { 6: sequence } } }),
      send: async (method,path,{task}) => {
        assert.equal(method, 'patch');
        const r = task.repeatOptions;
        writes.push(r);
        sequence = r.frequency && { id: 6, frequency: r.frequency, duration: r.duration, selectedWeekDays: r.selectedDays,
          endDate: r.endsAt, monthlyRepeatType: r.monthlyRepeatType };
      },
    });
    for (const fields of [{ repeat_schedule: rule }, { repeat_schedule: rule }, { repeating: false }, { repeating: false }]) {
      const result = await update({ task_id: '4', ...fields });
      assert.equal(result.verified, true, frequency);
      assert.equal(result.repeating, !!fields.repeat_schedule);
    }
    assert.deepEqual(writes, [schedules.normalize(rule), { frequency: null }]);
  }
});

test('active is open but a conflicting completion date never verifies a reopen', async () => {
  const active = { id: 4, status: 'active' };
  const completed = { id: 4, status: 'completed', completedAt: '2027-06-09' };
  let task = active;
  const get = async () => ({ task });
  const complete = setTaskCompletion({ get, send: async () => { task = completed; } }, true);
  const reopen = setTaskCompletion({ get, send: async () => { task = { ...active, completedAt: completed.completedAt }; } }, false);
  assert.equal((await complete({ task_id: '4' })).verified, true);
  assert.equal((await reopen({ task_id: '4' })).uncertain_write, true);
  const conflicted = setTaskCompletion({ get, send: assert.fail }, false);
  assert.ok((await conflicted({ task_id: '4' })).error);
});

test('an ambiguous completion timeout reconciles the original task, while denial and cancellation stop immediately', async () => {
  for (const mode of ['timeout', 'denied', 'aborted']) {
    let reads = 0, writes = 0;
    const controller = new AbortController();
    const error = Object.assign(new Error(mode), { isAxiosError: true, response: mode === 'denied' ? { status: 403 } : undefined });
    const execute = setTaskCompletion({
      get: async () => ({ task: { id: 4, status: ++reads === 1 ? 'new' : 'completed' } }),
      send: async () => {
        writes++;
        if (mode === 'aborted') controller.abort();
        throw error;
      },
    }, true);
    const pending = execute({ task_id: '4' }, { signal: controller.signal });
    if (mode === 'timeout') assert.equal((await pending).verified, true);
    else await assert.rejects(pending, error);
    assert.equal(reads, mode === 'timeout' ? 2 : 1);
    assert.equal(writes, 1);
  }
});

for (const complete of [true, false]) {
  const status = complete ? 'completed' : 'new';
  const start = complete ? 'new' : 'completed';
  const command = complete ? 'complete' : 'uncomplete';
  test(command + ' targets only the requested occurrence and retries stale reads without replaying the write', async () => {
    const request = { signal: new AbortController().signal };
    let writes = 0, reads = 0;
    const execute = setTaskCompletion({
      get: async (path, opts) => {
        assert.equal(opts, request);
        assert.equal(path, '/projects/api/v3/tasks/4.json');
        return { task: { id: 4, sequenceId: 123, status: ++reads > 2 ? status : start } };
      },
      send: async (method,path,body,opts) => {
        assert.equal(opts, request);
        assert.deepEqual([method,path,body], ['put','/tasks/4/' + command + '.json',{}]);
        writes++;
      },
    }, complete);
    assert.equal((await execute({ task_id: '4' }, request)).verified, true);
    assert.equal((await execute({ task_id: '4' }, request)).unchanged, true);
    assert.equal(writes, 1);
    assert.equal(reads, 4);
  });
  test(command + ' rejects unknown status, wrong records and explicit permission denials', async () => {
    for (const flags of [{ status: 'unknown' }, { id: 5 }, { isArchived: true }, { userPermissions: { canEdit: false } },
      { userPermissions: { [complete ? 'canComplete' : 'canReopen']: false } }]) {
      const execute = setTaskCompletion({ get: async () => ({ task: { id: 4, status: start, ...flags } }), send: assert.fail }, complete);
      assert.ok((await execute({ task_id: '4' })).error);
    }
  });
  test(command + ' never treats an acknowledgment or a new occurrence as proof', async () => {
    let writes = 0;
    const execute = setTaskCompletion({
      get: async () => ({ task: writes ? { id: 5, status } : { id: 4, status: start } }),
      send: async () => { writes++; return { ok: true }; },
    }, complete);
    const result = await execute({ task_id: '4' });
    assert.equal(result.verified, false);
    assert.equal(result.uncertain_write, true);
    assert.equal(writes, 1);
  });
}

test('explicit date removal is a single verified update and its Slack receipt distinguishes a no-op',async()=>{
  const {verifiedTaskReply}=require('../../src/surfaces/slack/verified-task-reply');
  const e={id:'r',tool_name:'teamwork_update_task',access_mode:'write',status:'succeeded',audit:{complete_chain_verified:true}};
  const reply=result=>verifiedTaskReply([e],new Map([['r',{name:e.tool_name,result}]]));
  for(const set of ['start','due','both']){
    const start=set!=='due',due=set!=='start';
    const args={task_id:'4',clear_start_date:start,clear_due_date:due};
    let task={id:4,name:'Review',startDate:'2027-01-03',dueDate:'2027-01-04',sequenceId:null};
    let writes=0;
    const update=updateTeamworkTask({get:async()=>({task}),send:async(method,path,body)=>{
      writes++;
      assert.equal(method,'patch');
      assert.equal(path,'/projects/api/v3/tasks/4.json');
      assert.deepEqual(body,{task:{...start&&{startAt:null},...due&&{dueAt:null}}});
      task={...task,...start&&{startDate:null},...due&&{dueDate:null}};
    }});
    const out=await update(args);
    assert.equal(out.verified,true);
    assert.equal(reply(out).includes('No start date'),start);
    assert.equal(reply(out).includes('No due date'),due);
    assert.match(reply(await update(args)),/already matches/);
    assert.equal(writes,1);
  }
});

test('dates support a new value and a clear in the same edit, with no replay after a timeout',async()=>{
  let reads=0,writes=0;
  const before={id:4,startDate:'2027-01-01',dueDate:'2027-01-05',sequenceId:null};
  const after={...before,startDate:'2027-02-02',dueDate:null,estimateMinutes:10};
  const update=updateTeamworkTask({get:async()=>({task:++reads<3?before:after}),send:async(method,path,body)=>{
    writes++;
    assert.deepEqual(body,{task:{startAt:after.startDate,dueAt:null,estimatedMinutes:10}});
    throw Object.assign(new Error('Timeout'),{code:'ETIMEDOUT'});
  }});
  const result=await update({task_id:'4',start_date:after.startDate,clear_due_date:true,estimate_minutes:10});
  assert.ok(result.verified);
  assert.equal(writes,1);
  assert.equal(reads,3);
});

test('empty inputs never mean clear and only an explicit request can remove the repeat',async()=>{
  let writes=0;
  const task={id:4,sequenceId:5,startDate:'2027-01-01',dueDate:'2027-01-05'};
  const update=updateTeamworkTask({get:async()=>({task:writes?{...task,dueDate:null,sequenceId:null}:task}),
    send:async(method,path,body)=>{
      writes++;
      assert.deepEqual(body.task,{dueAt:null,repeatOptions:{frequency:null}});
    }});
  for(const fields of [{due_date:null},{start_date:''},{clear_due_date:true},{clear_due_date:'yes'},
    {clear_start_date:true,start_date:'2027-01-02'},{clear_due_date:true,due_date:'2027-01-03'},
    {clear_start_date:1},{clear_due_date:false},{clear_start_date:null}]){
    assert.ok((await update({task_id:'4',...fields})).error);
    assert.equal(writes,0);
  }
  assert.ok((await update({task_id:'4',clear_due_date:true,repeating:false})).verified);
  assert.equal(writes,1);
});

test('incomplete evidence and unintended date changes never confirm a clear',async()=>{
  for(const unexpected of [{dueDate:undefined},{startDate:null},{dueDate:'2027-01-05'},{id:5}]){
    const before={id:4,startDate:'2027-01-01',dueDate:'2027-01-05',sequenceId:null};
    let writes=0;
    const update=updateTeamworkTask({get:async()=>({task:writes?{...before,dueDate:null,...unexpected}:before}),
      send:async()=>{writes++;}});
    const out=await update({task_id:'4',clear_due_date:true});
    assert.equal(out.verified,false);
    assert.equal(out.uncertain_write,true);
    assert.equal(writes,1);
  }
});
