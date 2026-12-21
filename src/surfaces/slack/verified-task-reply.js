'use strict';

const taskWrites = new Set(['teamwork_create_task', 'teamwork_update_task', 'teamwork_complete_task', 'teamwork_reopen_task']);

// Render provider fields only after the signed execution and the independent task readback agree.
function verifiedTaskReply(executions, verified) {
  const writes = executions.filter(e => e.access_mode === 'write');
  if (!writes.length || new Set(writes.map(e => e.id)).size !== writes.length) return null;
  if (writes.some(e => !taskWrites.has(e.tool_name))) return null;
  const replies = writes.map(e => receipt(e, verified.get(e.id))).filter(Boolean);
  if (!replies.length) return null;
  const missing = writes.length - replies.length;
  const lines = [...new Set(replies)];
  if (missing) lines.push('I could not verify ' + missing + (missing === 1 ? ' other task change.' : ' other task changes.') +
    ' Check Teamwork before retrying.');
  return lines.join('\n\n');
}

const clean = text => String(text || '').replace(/[\r\n|<>\[\]`]/g, ' ').replace(/&/g, '&amp;').trim();
const taskLink = (url, name) => '<' + url + '|' + (clean(name) || 'the task') + '>';
function date(value) {
  const day = new Date(value.slice(0,10) + 'T00:00:00Z');
  return Number.isFinite(+day) ? day.toLocaleDateString('en-US', {
    month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC',
  }) : value.slice(0,10);
}

function receipt(e, item) {
  if (!item || !e.audit?.complete_chain_verified || e.tool_name !== item.name) return null;
  const r = item.result;
  if (!r.url || !/^\d+$/.test(r.task_id) || !r.url.endsWith('/app/tasks/'+r.task_id)) return null;
  if (/[<>\s|]/.test(r.url)) return null;
  const link = title => taskLink(r.url, title);
  if (r.verified === false && e.status === 'failed') {
    const fields = r.mismatch?.length ? r.mismatch.join(', ') : 'the requested fields';
    return 'I couldn’t verify ' + fields + '. Please check ' + link('the task in Teamwork') + ' before retrying.';
  }
  if (r.verified !== true || e.status !== 'succeeded') return null;
  if (e.tool_name === 'teamwork_complete_task' || e.tool_name === 'teamwork_reopen_task') {
    const complete = e.tool_name === 'teamwork_complete_task';
    if (r.status !== (complete ? 'completed' : 'reopened')) return null;
    if (r.unchanged) return link(r.name) + (complete ? ' is already complete.' : ' is already open.');
    return (complete ? 'I completed ' : 'I reopened ') + link(r.name) + '.';
  }
  const create = e.tool_name === 'teamwork_create_task';
  const action = create ? (r.already_created ? 'I found the existing task ' : 'I created ') : 'I updated ';
  const lines = [r.unchanged && !create ? link(r.name)+' already matches your request.' : action + link(r.name) + '.'];
  const title = (text, id) => id ? clean(text).replace(new RegExp(' - ' + Number(id) + '$'), '') : clean(text);
  if (r.project && r.tasklist) lines.push(title(r.project,r.project_id) + ' / ' + title(r.tasklist,r.tasklist_id));
  const show = key => create || !r.changed || r.changed.includes(key);
  const details = [];
  if (show('assignee_ids') && r.assignee_names?.length) {
    const names = r.assignee_names.map(clean);
    details.push(names.some(n => /^Teamwork user \d+$/i.test(n)) ? 'Assignment confirmed' : 'Assigned to ' + names.join(', '));
  }
  else if (!create && show('assignee_ids') && r.assignee_ids?.length === 0) details.push('Unassigned');
  if (show('start_date') && r.start_date) details.push('Starts ' + date(r.start_date));
  if (show('due_date') && r.due_date) details.push('Due ' + date(r.due_date));
  if (!create && r.changed?.includes('clear_start_date') && r.start_date===null) details.push('No start date');
  if (!create && r.changed?.includes('clear_due_date') && r.due_date===null) details.push('No due date');
  if (show('priority') && r.priority) details.push(r.priority + ' priority');
  if (show('progress') && Number.isInteger(r.progress) && (!create || r.progress)) details.push(r.progress + '% complete');
  if (r.repeating === false) details.push('No longer repeats');
  if (r.repeat_schedule) details.push('Repeats ' + require('../../integrations/teamwork-repeat-schedule').label(r.repeat_schedule));
  if (r.estimate_minutes) details.push(r.estimate_minutes + ' min estimated');
  if (details.length) lines.push(details.join(' · '));
  return lines.join('\n');
}

module.exports = { taskWrites, verifiedTaskReply, taskLink };
