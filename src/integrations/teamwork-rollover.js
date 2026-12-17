'use strict';

const { hash } = require('../runtime/source-attestation');
const { preserved } = require('./teamwork-subtask-move');
const { saved } = require('./teamwork-repeat-schedule');
const api = '/projects/api/v3';
const budgets = api + '/projects/budgets.json';
const taskPath = id => api + '/tasks/' + id + '.json';
const positive = n => Number.isSafeInteger(n) && n > 0;
const clean = s => String(s || '').replace(/[<>@*_`~\r\n\u2014]/g, ' ').slice(0, 80);
class ReviewError extends Error {}
function check(ok, message) {
  if (!ok) throw new ReviewError(message || 'I couldn’t verify the requested Teamwork records or access.');
}

// Imports sometimes append a provider ID to a human-readable title.
function displayName(item) {
  const title = String(item.name || '').trim();
  const suffix = [' - ' + item.id, ' (' + item.id + ')', ' (#' + item.id + ')'].find(s => title.endsWith(s));
  return clean(suffix ? title.slice(0,-suffix.length) : title);
}

const numberId = { type: 'integer', minimum: 1 };
const selection = { type: 'array', items: numberId, minItems: 1, maxItems: 50 };
const definition = {
  name: 'teamwork_preview_project_rollover',
  description: 'Prepare ONE private review of any combination of these changes to an existing project. Resolve task and list IDs yourself from live names. Never ask the requester for IDs. Delete explicit duplicate task IDs covered by monthly recurring tasks in the same list. Move only the named open top-level tasks directly into a task list across projects, with children, without a parent. Create one monthly repeating USD time and materials budget on a project without budgets (no stop date). Copy shared Table column order and visibility from the source project for everyone. Supply only explicitly requested sections. Use the total monthly dollar amount. No write until the requester confirms the server review. Do not recreate tasks, use a placeholder parent or infer more IDs.',
  input_schema: { type: 'object', additionalProperties: false, required: ['project_id'], properties: {
    project_id: { ...numberId, description: 'Destination project' },
    source_project_id: { ...numberId, description: 'Required for moving tasks or copying columns' },
    move_task_ids: selection, destination_tasklist_id: numberId,
    delete_duplicate_ids: selection, duplicate_tasklist_id: numberId,
    monthly_usd: { type: 'number', minimum: 0.01 }, start_date: { type: 'string', description: 'YYYY-MM-DD, first of month' },
    copy_shared_columns: { type: 'boolean' },
  } },
};

function validate(a) {
  const { project_id: target, source_project_id: source, move_task_ids: move, delete_duplicate_ids: drop } = a;
  check(positive(target) && Object.keys(a).every(k => Object.hasOwn(definition.input_schema.properties, k))
    && (move || drop || a.copy_shared_columns === true || a.monthly_usd !== undefined)
    && [undefined, true, false].includes(a.copy_shared_columns), 'Specify a destination project and the exact changes.');
  if (move || a.copy_shared_columns) check(positive(source) && source !== target, 'Specify distinct source and destination projects.');
  else check(source === undefined);
  for (const [ids, list] of [[move, a.destination_tasklist_id], [drop, a.duplicate_tasklist_id]]) {
    if (ids === undefined && list === undefined) continue;
    check(positive(list) && Array.isArray(ids) && ids.length && ids.length <= 50 && ids.every(positive)
      && new Set(ids).size === ids.length, 'Which list and tasks should I use? I can handle up to 50 tasks at once.');
  }
  check(!move?.some(id => drop?.includes(id)), 'A task cannot be both moved and deleted.');
  if (a.monthly_usd !== undefined || a.start_date !== undefined) {
    const cents = Math.round(a.monthly_usd * 100);
    check(positive(cents) && cents / 100 === a.monthly_usd && typeof a.start_date === 'string'
      && /^[1-9]\d{3}-(0[1-9]|1[0-2])-01$/.test(a.start_date), 'Specify the monthly amount in USD and first day of the month.');
  }
}

async function project(get, id, personId, budget) {
  const path = api + '/projects/' + id;
  const { person, included } = await get(path + '/people/' + personId + '.json?include=permissions');
  const p = included?.projectPermissions?.[personId];
  check(person?.id === personId && p?.active === true && p.canAccess === true && p.isArchived === false
    && p.inOwnerCompany === true && (p.projectAdministrator === true || person.isAdmin === true)
    && (!budget || (p.canViewProjectBudget === true && p.canManageProjectBudget === true)),
    'I need verified project admin access for the requester and budget management rights for a budget.');
  const { project: info } = await get(path + '.json');
  check(info?.id === id && info.status === 'active');
  return info;
}

async function list(get, id, target, expected) {
  const { tasklist: l } = await get(api + '/tasklists/' + id + '.json');
  check(l?.id === id && l.projectId === target && !l.isPrivate && !l.lockdown && l.status === 'new',
    'Check the destination project and open task list.');
  if (expected) {
    // Imported lists may have their own ID appended to the original title.
    const title = l.name?.trim().toLowerCase();
    check(title === expected.toLowerCase() || title === expected.toLowerCase() + ' - ' + id,
      'The selected tasks aren’t in the requested list. Which list should I use?');
  }
  return displayName(l);
}

async function task(get, id, projectId) {
  const { task: t } = await get(taskPath(id));
  check(t?.id === id && t.tasklist?.meta?.projectId === projectId && positive(t.tasklist.id)
    && t.status === 'new' && !t.parentTaskId && !t.parentTask && !t.isArchived && !t.deletedAt
    && !t.isPrivate && !t.lockdown && t.sequenceId === null && !t.sequence && t.userPermissions?.canEdit === true,
    'I couldn’t verify that every selected task is open, editable and independent of a recurring series.');
  return t;
}

const stamp = t => hash([t.tasklist.id, preserved(t), t.updatedAt]);
const monthEnd = s => new Date(Date.UTC(Number(s.slice(0,4)), Number(s.slice(5,7)), 0)).toISOString().slice(0,10);
function duplicate(t, keeper, included) {
  const rule = saved(keeper, included);
  return t.status === 'new' && t.sequenceId === null && !t.sequence && !t.parentTaskId && !t.parentTask
    && !t.isPrivate && !t.lockdown && !t.isArchived && !t.deletedAt && t.progress === 0 && !t.attachments?.length
    && !t.hasDeskTickets && !t.proofs?.length && !t.crmDealIds?.length
    && keeper.status === 'new' && !keeper.deletedAt && !keeper.isArchived && keeper.tasklist.id === t.tasklist.id
    && rule?.frequency === 'monthly' && rule.monthlyRepeatType === 'lastDayOfMonth'
    && keeper.startDate?.endsWith('-01') && keeper.dueDate === monthEnd(keeper.startDate)
    && t.startDate?.endsWith('-01') && t.dueDate === monthEnd(t.startDate)
    && t.startDate > keeper.dueDate && (!rule.endsAt || t.dueDate <= rule.endsAt)
    && preserved(t) === preserved({ ...keeper, startDate: t.startDate, dueDate: t.dueDate });
}

const months = ['January','February','March','April','May','June','July','August','September','October','November','December'];
function matchesLabel(task, label) {
  const name = task?.name?.trim().toLowerCase();
  return name === label.toLowerCase() || name?.endsWith(' - ' + label.toLowerCase());
}

async function duplicates(get, a, scope) {
  const id = a.duplicate_tasklist_id;
  const { tasks, included, meta } = await get(api + '/tasklists/' + id +
    '/tasks.json?pageSize=250&include=taskSequences&getSubTasks=true&nestSubTasks=false&includeCompletedTasks=true');
  check(Array.isArray(tasks) && meta?.page?.hasMore === false && meta.page.count === tasks.length
    && tasks.every(t => t.tasklist?.id === id && t.tasklist.meta?.projectId === a.project_id),
    'I need the complete list to verify recurring coverage. No deletion planned.');
  const selected = a.delete_duplicate_ids.map(id => tasks.find(row => row.id === id));
  check(selected.every(Boolean), 'A selected task is missing. Refresh the task selection before cleanup.');
  const labels = scope?.labels || [];
  for (const label of labels) {
    const names = new Set(selected.filter(t => matchesLabel(t,label)).map(t => t.name));
    check(names.size === 1, 'I couldn’t match each label to one set of duplicates. Which task names should I use?');
  }
  const keepersById = new Map();
  const entries = selected.filter(t => !labels.length || labels.some(label => matchesLabel(t,label))).map(t => {
    const id = t.id;
    const keepers = tasks.filter(k => k.sequenceId && duplicate(t, k, included));
    check(keepers.length === 1 && !tasks.some(row => row.parentTaskId === id || row.parentTask?.id === id),
      'I couldn’t match every duplicate to one monthly task without affecting subtasks. I’ll leave those tasks in place.');
    const keeper = keepers[0];
    const month = months[Number(keeper.startDate.slice(5,7))-1];
    check(!scope?.month || month.toLowerCase() === scope.month,
      'The recurring tasks start in ' + month + '. Should I keep those monthly tasks?');
    keepersById.set(keeper.id, month);
    return { id, stamp: stamp(t), keeper: keeper.id, series: keeper.sequenceId };
  });
  const starts = [...new Set(keepersById.values())].join(' and ');
  const names = labels.length ? labels.map(label => label.length <= 3 ? label.toUpperCase() : label).join(' and ') + ' ' : '';
  const cadence = keepersById.size === 1 ? 'task already repeats' : 'tasks already repeat';
  return { entries, summary: 'The ' + starts + ' ' + names + cadence + ' monthly.' };
}

// The shared task Table is a project-specific temporary data view with a blank owner.
// Never copy personal filters, sorting, sharing lists or arbitrary provider fields.
async function columns(get, id) {
  const { dataViews } = await get('/me/dataviews.json?dataType=teamwork%2Ftasks&projectId=' + id +
    '&includeTemporary=true&isTemporary=true&userId=0&useCaching=false');
  check(Array.isArray(dataViews) && dataViews.length <= 1);
  if (!dataViews.length) return null;
  const v = dataViews[0];
  check(v.isTemporary === true && v.isProjectSpecific === true && v.dataType === 'teamwork/tasks'
    && Number(v.projectId) === id && ['', '0', 0].includes(v.userId));
  const rows = Object.entries(v.displaySettings?.columns || {});
  check(rows.length > 0 && rows.every(([key, c]) => /^[a-zA-Z][\w-]{0,60}$/.test(key)
    && typeof c?.enabled === 'boolean' && /^\d{1,4}$/.test(String(c.position))));
  // Teamwork can return both cf123 and cf-123 for the same hidden field.
  // Only coalesce identical settings. A real collision still blocks the copy.
  const result = Object.create(null);
  for (const [raw, c] of rows) {
    const key=raw.replace(/^cf(\d+)$/, 'cf-$1');
    const setting={enabled:c.enabled, position:Number(c.position)};
    check(!result[key] || hash(result[key])===hash(setting),'The shared Table has conflicting settings for one field.');
    result[key]=setting;
  }
  check(result.name?.enabled && new Set(Object.values(result).map(c=>c.position)).size === Object.keys(result).length,
    'The shared Table has an ambiguous column order. I haven’t copied it.');
  return result;
}

async function budgetRows(get, id) {
  const { budgets: rows, meta } = await get(budgets + '?projectIds=' + id);
  check(Array.isArray(rows) && meta?.page?.hasMore === false && meta.page.count === rows.length
    && rows.every(b => b.projectId === id));
  return rows;
}

async function preview(get, a, personId, approved, scope) {
  validate(a);
  check(positive(personId) && (!a.monthly_usd || approved === true));
  const target = await project(get, a.project_id, personId, !!a.monthly_usd);
  const source = a.source_project_id && await project(get, a.source_project_id, personId, false);
  const plan = { personId, input: a, title: displayName(target), steps: [] };
  if (scope) plan.scope = scope;
  if (a.move_task_ids) {
    if (scope?.years.length) {
      const [from,to] = scope.years;
      check(source.name.match(/\b20\d\d\b/g)?.join() === from && target.name.match(/\b20\d\d\b/g)?.join() === to,
        'Those years don’t match the saved projects. Which project should the tasks move from and to?');
    }
    const name = await list(get, a.destination_tasklist_id, target.id, scope?.list);
    const sourceLists = new Set();
    plan.moves = [];
    for (const id of a.move_task_ids) {
      const t = await task(get, id, source.id);
      sourceLists.add(t.tasklist.id);
      plan.moves.push({ id, stamp: stamp(t) });
    }
    if (scope?.list) {
      check(sourceLists.size === 1, 'The selected tasks span multiple lists. Which source list should I use?');
      await list(get, [...sourceLists][0], source.id, scope.list);
    }
    plan.steps.push('Move ' + plan.moves.length + (plan.moves.length === 1 ? ' task' : ' tasks') +
      ' from ' + displayName(source) + ' to ' + name + ', including any subtasks.');
  }
  if (a.delete_duplicate_ids) {
    const name = await list(get, a.duplicate_tasklist_id, target.id);
    const { entries, summary } = await duplicates(get, a, scope);
    if (scope) plan.input = { ...a, delete_duplicate_ids: entries.map(t => t.id) };
    plan.steps.unshift(summary);
    if (!scope?.verifyOnly) {
      plan.deletions = entries;
      plan.steps.splice(1, 0, 'Delete ' + entries.length + (entries.length === 1 ? ' duplicate task in ' : ' duplicate tasks in ') + name + '.');
    }
  }
  if (a.monthly_usd) {
    const { account } = await get('/account.json');
    check(account?.isMultiCurrencyInUse === false && account.currency?.code === 'USD'
      && Number(account.currency.decimalPoints) === 2, 'I couldn’t verify a single USD currency.');
    check(target.activePages?.finance && target.budgetCount === 0 && !(await budgetRows(get, target.id)).length,
      'Finance is unavailable or the project already has a budget. I won’t replace or duplicate a budget.');
    plan.steps.push('Create a repeating time and materials budget of $' + a.monthly_usd.toFixed(2) +
      ' USD per month starting ' + a.start_date + ', for billable time, with no stop date.');
  }
  if (a.copy_shared_columns) {
    check(source.activePages?.table && target.activePages?.table);
    const from = await columns(get, source.id);
    check(from, 'The source has no shared Table layout. Ask a project admin to save the shared view first.');
    const to = await columns(get, target.id);
    if (hash(from) !== hash(to)) {
      const visible = Object.keys(from).filter(k => from[k].enabled).sort((x,y) => from[x].position - from[y].position);
      if (visible.some(k => k.startsWith('cf-'))) {
        const { customfields } = await get(api + '/customfields.json?projectIds=' + target.id + '&pageSize=250');
        check(visible.filter(k => k.startsWith('cf-')).every(k => customfields?.some(f => f.entity === 'task'
          && 'cf-' + f.id === k && (!f.projectId || f.projectId === target.id))), 'A visible custom field is unavailable in the destination.');
      }
      plan.columns = from;
      plan.previous = hash(to);
      plan.steps.push('Copy the shared Table layout from ' + displayName(source) + ' for everyone on the project.');
    }
  }
  return plan;
}

async function removeDuplicate(get, send, a, entry) {
  const id = entry.id;
  const t = await task(get, id, a.project_id);
  const { task: keeper, included } = await get(taskPath(entry.keeper) + '?include=taskSequences');
  check(stamp(t) === entry.stamp && keeper?.id === entry.keeper && keeper.sequenceId === entry.series
    && keeper.tasklist?.meta?.projectId === a.project_id && duplicate(t, keeper, included));
  // DELETE cascades. A hidden completed child or time entry makes a look-alike unsafe.
  for (const [endpoint, field] of [['comments','comments'], ['time','timelogs'], ['subtasks','tasks']]) {
    const data = await get(api + '/tasks/' + id + '/' + endpoint + '.json?pageSize=1&includeCompletedTasks=true');
    check(data.meta?.page?.count === 0 && data.meta.page.hasMore === false
      && Array.isArray(data[field]) && data[field].length === 0,
      'I couldn’t rule out task history or subtasks, so I left that task in place.');
  }
  await send('DELETE', taskPath(id));
  // Single-task reads can return a deleted task. Never infer success from lost access.
  try {
    const { task: after } = await get(taskPath(id));
    check(after?.id === id && after.deletedAt);
  } catch (error) {
    if (error.response?.status !== 404) throw error;
    const { tasks, meta } = await get(api + '/tasklists/' + a.duplicate_tasklist_id +
      '/tasks.json?pageSize=250&includeCompletedTasks=true&getSubTasks=true&nestSubTasks=false');
    check(meta?.page?.hasMore === false && Array.isArray(tasks) && tasks.length === meta.page.count
      && tasks.some(row => row.id === entry.keeper) && !tasks.some(row => row.id === id));
  }
}

async function createBudget(get, send, a) {
  const id = a.project_id;
  check(!(await budgetRows(get, id)).length);
  const budget = { projectId: id, type: 'FINANCIAL', budgetCategory: 'STANDARD', timelogType: 'BILLABLE',
    financialCapacity: Math.round(a.monthly_usd * 100), isRetainer: false, isPrepaid: false,
    isRepeating: true, repeatPeriod: 1, repeatUnit: 'MONTH', startDateTime: a.start_date };
  const result = await send('POST', budgets, { budget });
  check(positive(result?.budget?.id));
  const rows = await budgetRows(get, id);
  const b = rows.find(x => x.id === result.budget.id);
  check(b && b.startDate === a.start_date && b.endDate === monthEnd(a.start_date)
    && (!b.currencyCode || b.currencyCode === 'USD') && ['ACTIVE','UPCOMING'].includes(b.status)
    && Object.entries(budget).every(([k,v]) => k === 'startDateTime' || b[k] === v));
  return b.id;
}

async function copyColumns(get, send, plan) {
  const a = plan.input;
  check(hash(await columns(get, a.source_project_id)) === hash(plan.columns)
    && hash(await columns(get, a.project_id)) === plan.previous);
  const dataview = { dataType: 'teamwork/tasks', projectId: a.project_id, isProjectSpecific: true,
    userId: 0, description: '', sortBy: '', sortOrder: 'asc', isTemporary: true, isDefault: false,
    displaySettings: { columns: plan.columns } };
  await send('POST', '/me/dataviews.json', { dataview, get: '' });
  check(hash(await columns(get, a.project_id)) === hash(plan.columns));
}

async function apply(get, send, plan, personId, approved) {
  const a = plan.input;
  const moved = [], deleted = [], receipts = [];
  let step = 'project and permission checks';
  try {
    // Freeze both sides of the move, the surviving series and both table layouts.
    // Display wording changes across releases. Preserve the frozen IDs, field
    // fingerprints, owner, source and destination, including old pending plans.
    const comparable = p => hash({ ...p, title: displayName({name:p.title,id:p.input.project_id}), steps: undefined });
    check(comparable(await preview(get, a, personId, approved, plan.scope)) === comparable(plan),
      'Something in the project changed. I’ll need to check the selection again.');
    for (const entry of plan.moves || []) {
      const id = entry.id;
      step = 'moving tasks';
      const before = await task(get, id, a.source_project_id);
      check(stamp(before) === entry.stamp);
      await send('PUT', '/tasks/' + id + '/move.json',
        { taskId: id, projectId: a.project_id, tasklistId: a.destination_tasklist_id });
      const after = await task(get, id, a.project_id);
      check(after.tasklist.id === a.destination_tasklist_id && preserved(before) === preserved(after));
      moved.push(id);
    }
    for (const entry of plan.deletions || []) {
      step = 'removing duplicates';
      await removeDuplicate(get, send, a, entry);
      deleted.push(entry.id);
    }
    if (a.monthly_usd) {
      step = 'setting up the monthly budget';
      await project(get, a.project_id, personId, true);
      await createBudget(get, send, a);
      receipts.push('I set up the monthly budget.');
    }
    if (plan.columns) {
      step = 'copying the shared Table';
      await copyColumns(get, send, plan);
      receipts.push('I copied the shared Table columns in the same order.');
    }
    step = null;
  } catch (error) {
    if (error instanceof ReviewError) receipts.push(error.message);
  }
  if (plan.deletions && deleted.length) receipts.unshift('I deleted ' + deleted.length +
    (deleted.length === 1 ? ' duplicate' : ' duplicates') + ' and kept the monthly tasks.');
  if (a.move_task_ids && moved.length) receipts.unshift('I moved ' + moved.length + (moved.length === 1 ? ' task.' : ' tasks.'));
  if (step) receipts.push('I stopped while ' + (step === 'project and permission checks' ? 'checking the project and permissions' : step) +
    '. I couldn’t verify the rest, so I didn’t retry.');
  return { verified: !step, moved, deleted, message: displayName({name:plan.title,id:a.project_id}) + '\n' + receipts.join(' ') };
}

module.exports = { definition, preview, apply, ReviewError, displayName };
