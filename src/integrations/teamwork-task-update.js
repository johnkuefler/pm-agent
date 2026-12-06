'use strict';

const dateOnly = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
  && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0,10) === value;

function updateTeamworkTask({ get, send }) {
  return async function update(input, request = {}) {
    const { task_id, name, start_date, due_date, assignee_ids, priority, progress } = input;
    if (!/^\d+$/.test(task_id)) return { error: 'A verified task ID is required.' };
    const path = '/projects/api/v3/tasks/' + task_id + '.json';
    const before = (await get(path, request)).task;
    if (!before || String(before.id) !== String(task_id)) return { error: 'Could not verify the task.' };
    const start = start_date ?? before.startDate?.slice(0,10), due = due_date ?? before.dueDate?.slice(0,10);
    if ((start_date !== undefined && !dateOnly(start_date)) || (due_date !== undefined && !dateOnly(due_date))
      || ((start_date || due_date) && start && due && start > due)) return { error: 'The requested dates are invalid. Ask for clarification.' };
    if (assignee_ids && (!Array.isArray(assignee_ids) || !assignee_ids.every(id => /^\d+$/.test(id))))
      return { error: 'Use verified assignee IDs.' };
    if ((progress !== undefined && (!Number.isInteger(progress) || progress < 0 || progress > 100))
      || (priority !== undefined && !['low','medium','high'].includes(priority))) return { error: 'Invalid priority or progress.' };
    const patch = {};
    if (name) patch.content = name;
    if (start_date) patch['start-date'] = start_date.replaceAll('-', '');
    if (due_date) patch['due-date'] = due_date.replaceAll('-', '');
    if (assignee_ids) patch['responsible-party-id'] = assignee_ids.join(',');
    if (priority) patch.priority = priority;
    if (progress !== undefined) patch.progress = progress;
    if (!Object.keys(patch).length) return { error: 'Specify what to change.' };
    await send('put', '/tasks/' + task_id + '.json', { 'todo-item': patch }, request);
    const readback = await get(path + '?include=users', request);
    const actual = readback.task;
    const ids = (actual?.assignees || []).filter(a => !a.type || a.type === 'users').map(a => String(a.id)).sort();
    if (!actual || String(actual.id) !== String(task_id) || (name && actual.name !== name)
      || (start_date && actual.startDate?.slice(0,10) !== start_date) || (due_date && actual.dueDate?.slice(0,10) !== due_date)
      || (priority && actual.priority !== priority) || (progress !== undefined && Number(actual.progress) !== progress)
      || (assignee_ids && JSON.stringify(ids) !== JSON.stringify(assignee_ids.map(String).sort()))) {
      return { error: 'Teamwork accepted the update, but the task fields could not all be verified. Check the task before retrying.' };
    }
    return { ok: true, verified: true, task_id: String(actual.id), name: actual.name, start_date: actual.startDate,
      due_date: actual.dueDate, priority: actual.priority, progress: actual.progress, assignee_ids: ids,
      assignee_names: require('./teamwork-task-request').taskAssigneeNames(ids, readback),
      url: String(process.env.TEAMWORK_BASE_URL || '').replace(/\/$/, '') + '/app/tasks/' + actual.id };
  };
}

module.exports = { updateTeamworkTask };
