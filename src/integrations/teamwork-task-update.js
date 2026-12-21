'use strict';

const schedules = require('./teamwork-repeat-schedule');
const { validId, isUser, taskAssigneeNames } = require('./teamwork-task-request');
const { setTimeout: wait } = require('node:timers/promises');

const available = (task, id) => task && String(task.id) === String(id) && !task.deletedAt && !task.isArchived
  && !['deleted', 'archived'].includes(task.status);

function setTaskCompletion({ get, send }, complete) {
  return async ({ task_id }, request = {}) => {
    if (!validId(task_id)) return { error: 'A verified task ID is required.' };
    const path = '/projects/api/v3/tasks/' + task_id + '.json';
    const read = async () => (await get(path, request)).task;
    const state = task => {
      if (!available(task, task_id)) return undefined;
      if (task.status === 'completed') return true;
      if (!task.completedAt && ['new', 'active', 'reopened', 'started'].includes(task.status)) return false;
    };
    const before = await read();
    const current = state(before);
    if (current === undefined) return { error: 'Could not verify the current task status.' };
    const target = { task_id: String(task_id), url: String(process.env.TEAMWORK_BASE_URL || '').replace(/\/$/, '') + '/app/tasks/' + task_id };
    const result = { ...target, ...(before.name && { name: before.name }), ok: true, verified: true, status: complete ? 'completed' : 'reopened' };
    if (current === complete) return { ...result, unchanged: true };
    const permissions = before.userPermissions;
    if (permissions?.canEdit === false || permissions?.[complete ? 'canComplete' : 'canReopen'] === false)
      return { error: 'No permission to change this task status.' };
    // Completing a recurring task can generate another occurrence. Never replay the PUT or follow a new ID.
    try { await send('put', '/tasks/' + task_id + (complete ? '/complete.json' : '/uncomplete.json'), {}, request); }
    catch (error) {
      if (request.signal?.aborted) throw Object.assign(error, { uncertain_write: true });
      if (error.response?.status < 500 && error.response.status !== 408) throw error;
    }
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        if (attempt) await wait(250, undefined, { signal: request.signal });
        if (state(await read()) === complete) return result;
      } catch (error) {
        if (request.signal?.aborted) throw Object.assign(error, { uncertain_write: true });
        const status = error.response?.status;
        if (status < 500 && status !== 404) break;
      }
    }
    return { ...target, verified: false, uncertain_write: true, mismatch: ['status'],
      error: 'Could not confirm the task status. Check the original task before retrying.' };
  };
}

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
    const { task_id, name, start_date, due_date, assignee_ids, priority, progress, repeating, estimate_minutes } = input;
    if (estimate_minutes !== undefined && (!Number.isInteger(estimate_minutes) || estimate_minutes < 1 || estimate_minutes > 100000))
      return { error: 'Use a whole number of minutes from 1 to 100000 for the new effort estimate.' };
    if (!validId(task_id)) return { error: 'A verified task ID is required.' };
    const {clear_start_date:clearStart=false,clear_due_date:clearDue=false}=input;
    if(typeof clearStart!=='boolean' || typeof clearDue!=='boolean' ||
        (clearStart && start_date!==undefined) || (clearDue && due_date!==undefined))
      return {error:'Choose whether to set or clear each date.'};
    const path = '/projects/api/v3/tasks/' + task_id + '.json';
    let schedule;
    if (input.repeat_schedule !== undefined) {
      if (repeating !== undefined) return { error: 'Choose either a repeat schedule or removal.' };
      try { schedule = schedules.normalize(input.repeat_schedule); }
      catch (error) { return { error: error.message }; }
    }
    const initial = schedule ? await schedules.readSchedule(get, path, request) : await get(path, request);
    const before = initial.task;
    if (!available(before, task_id) || before.userPermissions?.canEdit === false) return { error: 'Could not verify an editable task.' };
    if (name !== undefined && (typeof name !== 'string' || !name.trim())) return { error: 'Provide a task title.' };
    if (repeating !== undefined && repeating !== false) return { error: 'Use repeating=false to turn off repeats.' };
    if ((repeating === false || schedule) && (before.parentTaskId || before.parentTask?.id))
      return { error: 'Teamwork subtasks inherit repeats from their parent. Ask to change the parent task.', parent_task_id: before.parentTaskId || before.parentTask.id };
    if (repeating === false && taskRepeats(before) === undefined) return { error: 'Teamwork did not return the current repeat setting.' };
    if(clearDue && repeating!==false && (schedule || before.sequenceId || before.sequence))
      return {error:'Repeating tasks need a due date. Should I also stop the repeat? Nothing changed.'};
    const start = clearStart ? null : start_date ?? before.startDate?.slice(0,10);
    const due = clearDue ? null : due_date ?? before.dueDate?.slice(0,10);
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
    if (assignee_ids !== undefined && (!Array.isArray(assignee_ids) || !assignee_ids.every(validId)))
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
    const changeRepeat = addSchedule || (repeating === false && taskRepeats(before));
    const clearDates=clearStart && before.startDate!==null || clearDue && before.dueDate!==null;
    const useV3 = clearDates || changeRepeat || (estimate_minutes !== undefined && estimate_minutes !== before.estimateMinutes);
    if (useV3) {
      // The v3 endpoint distinguishes an explicit null frequency from an omitted field.
      // Include any other requested edits in this write so they succeed or fail together.
      const task = {};
      if (changeRepeat) task.repeatOptions = schedule || { frequency: null };
      if (estimate_minutes !== undefined) task.estimatedMinutes = estimate_minutes;
      if (name) task.name = name;
      if (start_date || clearStart) task.startAt = start;
      if (due_date || clearDue) task.dueAt = due;
      if (assignee_ids) task.assignees = { userIds: assignee_ids.map(Number), companyIds: [], teamIds: [] };
      if (priority) task.priority = priority;
      if (progress !== undefined) task.progress = progress;
      try { await send('patch', path, { task }, request); }
      catch (error) {
        // A connector timeout can follow a committed PATCH. Reconcile by task ID, never by repeating the write.
        const timedOut = ['ECONNABORTED', 'ETIMEDOUT'].includes(error.code) || error.response?.status === 408;
        if (request.signal?.aborted || (!timedOut && !(addSchedule && schedules.sequencePending(error)))) throw error;
      }
    } else if (Object.keys(patch).length) {
      await send('put', '/tasks/' + task_id + '.json', { 'todo-item': patch }, request);
    } else if (!clearStart && !clearDue && repeating !== false && !schedule && estimate_minutes === undefined) return { error: 'Specify what to change.' };
    // Retry only the independent read. Replaying a PATCH can create another series.
    const wrote = useV3 || Object.keys(patch).length > 0;
    const read = () => schedule ? schedules.readSchedule(get, path, request, schedule) : get(path + '?include=users', request);
    // Missing fields are not evidence of removal. A single-date clear must
    // also preserve the other date unless the requester changed it.
    const datesMatch=t=>Boolean(t) &&
      (clearStart ? t.startDate===null : start_date ? t.startDate?.slice(0,10)===start_date : !clearDue || t.startDate===before.startDate) &&
      (clearDue ? t.dueDate===null : due_date ? t.dueDate?.slice(0,10)===due_date : !clearStart || t.dueDate===before.dueDate);
    let readback;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        if (attempt) await wait(250, undefined, { signal: request.signal });
        readback = await read();
        if (datesMatch(readback.task) && (estimate_minutes === undefined || readback.task?.estimateMinutes === estimate_minutes)) break;
      }
      catch (error) {
        if (attempt || request.signal?.aborted || error.response?.status < 500)
          throw Object.assign(error, { uncertain_write: wrote });
      }
    }
    const actual = readback.task;
    const ids = (actual?.assignees || []).filter(isUser).map(a => String(a.id)).sort();
    if (!available(actual, task_id) || (name && actual.name !== name)
      || (estimate_minutes !== undefined && actual.estimateMinutes !== estimate_minutes)
      || (schedule && !schedules.matches(schedules.saved(actual, readback.included), schedule))
      || (repeating === false && taskRepeats(actual) !== false)
      || !datesMatch(actual)
      || (priority && actual.priority !== priority) || (progress !== undefined && (actual.progress == null || Number(actual.progress) !== progress))
      || (assignee_ids && (actual.assignees?.length !== ids.length || JSON.stringify(ids) !== JSON.stringify(assignee_ids.map(String).sort())))) {
      return { uncertain_write: wrote, error: 'Teamwork accepted the update, but the task fields could not all be verified. Check the task before retrying.',
        verified:false,task_id:String(task_id),url:String(process.env.TEAMWORK_BASE_URL || '').replace(/\/$/, '') + '/app/tasks/' + task_id };
    }
    return { ok: true, verified: true, task_id: String(actual.id),
      changed: Object.keys(input).filter(k => k !== 'task_id' && input[k] !== undefined && !(k.startsWith('clear_') && !input[k])),
      ...(!wrote && (clearStart || clearDue) && {unchanged:true}), name: actual.name, start_date: actual.startDate,
      due_date: actual.dueDate, priority: actual.priority, progress: actual.progress, assignee_ids: ids,
      ...(estimate_minutes !== undefined && { estimate_minutes: actual.estimateMinutes }),
      ...(repeating === false && { repeating: false }), ...(schedule && {repeating:true, repeat_schedule:schedule}),
      assignee_names: taskAssigneeNames(ids, readback),
      url: String(process.env.TEAMWORK_BASE_URL || '').replace(/\/$/, '') + '/app/tasks/' + actual.id };
  };
}

module.exports = { updateTeamworkTask, taskRepeats, setTaskCompletion };
