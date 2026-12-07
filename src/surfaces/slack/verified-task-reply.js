'use strict';

// Render provider fields only after the signed execution and the independent task readback agree.
function verifiedTaskReply(executions, verified) {
  const writes = executions.filter(e => e.access_mode === 'write');
  if (writes.length !== 1) return null;
  const e = writes[0];
  const item = verified.get(e.id);
  if (!item || e.status !== 'succeeded' || !e.audit?.complete_chain_verified || e.tool_name !== item.name
    || !['teamwork_create_task','teamwork_update_task'].includes(item.name)) return null;
  const r = item.result;
  if (r.verified !== true || !r.url || !r.task_id) return null;
  const fields = [r.project && r.tasklist ? r.project + ' / ' + r.tasklist : '',
    r.start_date ? 'Start: ' + r.start_date.slice(0,10) : '', r.due_date ? 'Due: ' + r.due_date.slice(0,10) : '',
    r.estimate_minutes ? 'Estimate: ' + r.estimate_minutes + ' min' : '', r.priority ? 'Priority: ' + r.priority : '',
    Number.isInteger(r.progress) ? 'Progress: ' + r.progress + '%' : '', r.repeating === false ? 'Repeats: Off' : '',
    r.repeat_schedule ? 'Repeats: ' + require('../../integrations/teamwork-repeat-schedule').label(r.repeat_schedule) : '',
    r.assignee_names?.length ? 'Assigned to: ' + r.assignee_names.join(', ') : ''];
  return [r.name, fields.filter(Boolean).join(' · '), r.url].join('\n');
}

module.exports = { verifiedTaskReply };
