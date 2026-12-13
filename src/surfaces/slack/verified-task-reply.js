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

function receipt(e, item) {
  if (!item || !e.audit?.complete_chain_verified || e.tool_name !== item.name) return null;
  const r = item.result;
  if (!r.url || !/^\d+$/.test(r.task_id) || !r.url.endsWith('/app/tasks/'+r.task_id)) return null;
  if (r.verified === false && e.status === 'failed') {
    const fields = r.mismatch?.length ? r.mismatch.join(', ') : 'the requested fields';
    return 'Teamwork returned this task, but I couldn’t verify ' + fields + '. Check it here before retrying.\n' + r.url;
  }
  if (r.verified !== true || e.status !== 'succeeded') return null;
  if (e.tool_name === 'teamwork_complete_task' || e.tool_name === 'teamwork_reopen_task') {
    const complete = e.tool_name === 'teamwork_complete_task';
    if (r.status !== (complete ? 'completed' : 'reopened')) return null;
    const status = r.unchanged ? (complete ? 'Already complete' : 'Already open') : (complete ? 'Completed' : 'Reopened');
    return status + '\n' + r.url;
  }
  const fields = [
    r.start_date ? 'Start: ' + r.start_date.slice(0,10) : '', r.due_date ? 'Due: ' + r.due_date.slice(0,10) : '',
    r.priority ? 'Priority: ' + r.priority : '',
    Number.isInteger(r.progress) ? 'Progress: ' + r.progress + '%' : '', r.repeating === false ? 'Repeats: Off' : '',
    r.repeat_schedule ? 'Repeats: ' + require('../../integrations/teamwork-repeat-schedule').label(r.repeat_schedule) : '',
    r.assignee_names?.length ? 'Assigned to: ' + r.assignee_names.join(', ') : '',
    r.estimate_minutes ? 'Estimate: ' + r.estimate_minutes + ' min' : ''];
  // Keep project names like 'Support Retainer' separate from dates and effort
  // so they cannot be mistaken for a monetary amount by the egress guard.
  const destination = r.project && r.tasklist ? r.project + ' / ' + r.tasklist : '';
  return [r.name, destination, fields.filter(Boolean).join(' · '), r.url].filter(Boolean).join('\n');
}

module.exports = { taskWrites, verifiedTaskReply };
