'use strict';

const schedules = require('./teamwork-repeat-schedule');

const dateOnly = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
  && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0,10) === value;

function taskRepeats(task) {
  if (!task || task.parentTaskId || task.parentTask?.id) return undefined;
  // An omitted relationship is unknown. Only an explicitly cleared sequence confirms removal.
  if (task.sequenceId === null && task.sequence == null) return false;
  if (Number(task.sequenceId) > 0) return true;
  return undefined;
}

function updateTeamworkTask({ get, send }) {
  return async function update(input, request = {}) {
    const { task_id, name, start_date, due_date, assignee_ids, priority, progress, repeating } = input;
    if (!/^\d+$/.test(task_id)) return { error: 'A verified task ID is required.' };
    const path = '/projects/api/v3/tasks/' + task_id + '.json';
    let schedule;
    if (input.repeat_schedule !== undefined) {
      if (repeating !== undefined) return { error: 'Choose either a repeat schedule or removal.' };
      try { schedule = schedules.normalize(input.repeat_schedule); }
      catch (error) { return { error: error.message }; }
    }
    const initial = schedule ? await schedules.readSchedule(get, path, request) : await get(path, request);
    const before = initial.task;
    if (!before || String(before.id) !== String(task_id)) return { error: 'Could not verify the task.' };
    if (repeating !== undefined && repeating !== false) return { error: 'Use repeating=false to turn off repeats.' };
    if ((repeating === false || schedule) && (before.parentTaskId || before.parentTask?.id))
      return { error: 'Teamwork subtasks inherit repeats from their parent. Ask to change the parent task.', parent_task_id: before.parentTaskId || before.parentTask.id };
    if (repeating === false && taskRepeats(before) === undefined) return { error: 'Teamwork did not return the current repeat setting.' };
    const start = start_date ?? before.startDate?.slice(0,10), due = due_date ?? before.dueDate?.slice(0,10);
    let addSchedule = false;
    if (schedule) {
      if (!dateOnly(due)) return { error: 'What is the first due date for this repeating task?' };
      if (schedule.endsAt && schedule.endsAt <= due) return { error: 'The repeat end date must follow the first due date.' };
      const current = schedules.saved(before, initial.included);
      if (current === undefined) return { error: 'Teamwork did not return the current repeat schedule.' };
      if (current && !schedules.matches(current, schedule)) return { error: 'This task already has a different schedule: '+schedules.label(current)+'. Ask before removing it.' };
      addSchedule = current === false;
    }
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
    if (addSchedule || (repeating === false && taskRepeats(before))) {
      // The v3 endpoint distinguishes an explicit null frequency from an omitted field.
      // Include any other requested edits in this write so they succeed or fail together.
      const task = { repeatOptions: schedule || { frequency: null } };
      if (name) task.name = name;
      if (start_date) task.startAt = start_date;
      if (due_date) task.dueAt = due_date;
      if (assignee_ids) task.assignees = { userIds: assignee_ids.map(Number), companyIds: [], teamIds: [] };
      if (priority) task.priority = priority;
      if (progress !== undefined) task.progress = progress;
      try { await send('patch', path, { task }, request); }
      catch (error) { if (!addSchedule || !schedules.sequencePending(error)) throw error; }
    } else if (Object.keys(patch).length) {
      await send('put', '/tasks/' + task_id + '.json', { 'todo-item': patch }, request);
    } else if (repeating !== false && !schedule) return { error: 'Specify what to change.' };
    // Retry only the independent read. Replaying a PATCH can create another series.
    const read = () => schedule ? schedules.readSchedule(get, path, request, schedule) : get(path + '?include=users', request);
    let readback;
    try { readback = await read(); }
    catch (error) {
      if (request.signal?.aborted || error.response?.status < 500) throw error;
      readback = await read();
    }
    const actual = readback.task;
    const ids = (actual?.assignees || []).filter(a => !a.type || a.type === 'users').map(a => String(a.id)).sort();
    if (!actual || String(actual.id) !== String(task_id) || (name && actual.name !== name)
      || (schedule && !schedules.matches(schedules.saved(actual, readback.included), schedule))
      || (repeating === false && taskRepeats(actual) !== false)
      || (start_date && actual.startDate?.slice(0,10) !== start_date) || (due_date && actual.dueDate?.slice(0,10) !== due_date)
      || (priority && actual.priority !== priority) || (progress !== undefined && Number(actual.progress) !== progress)
      || (assignee_ids && JSON.stringify(ids) !== JSON.stringify(assignee_ids.map(String).sort()))) {
      return { error: 'Teamwork accepted the update, but the task fields could not all be verified. Check the task before retrying.',
        verified:false,task_id:String(task_id),url:String(process.env.TEAMWORK_BASE_URL || '').replace(/\/$/, '') + '/app/tasks/' + task_id };
    }
    return { ok: true, verified: true, task_id: String(actual.id), name: actual.name, start_date: actual.startDate,
      due_date: actual.dueDate, priority: actual.priority, progress: actual.progress, assignee_ids: ids,
      ...(repeating === false && { repeating: false }), ...(schedule && {repeating:true, repeat_schedule:schedule}),
      assignee_names: require('./teamwork-task-request').taskAssigneeNames(ids, readback),
      url: String(process.env.TEAMWORK_BASE_URL || '').replace(/\/$/, '') + '/app/tasks/' + actual.id };
  };
}

module.exports = { updateTeamworkTask, taskRepeats };
