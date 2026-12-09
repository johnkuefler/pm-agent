'use strict';

// A service account may see more than the project's shared audience.
function locked(row) {
  return !(row?.isPrivate === false || row?.isPrivate === 0) || Boolean(row.lockdown || row.lockdownId);
}

function sharedTask(task, lists, projectId) {
  const list = lists?.[task.tasklistId || task.tasklist?.id];
  const project = task.projectId || task.project?.id || task.tasklist?.meta?.projectId;
  return !locked(task) && !locked(list) && !task.deletedAt && !list.deletedAt
    && String(list.projectId || list.project?.id) === String(projectId)
    && (!project || String(project) === String(projectId));
}

module.exports = { locked, sharedTask };
