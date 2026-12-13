'use strict';

// A service account may see more than the project's shared audience.
function locked(row) {
  return !(row?.isPrivate === false || row?.isPrivate === 0) || Boolean(row.lockdown || row.lockdownId);
}

function sharedTask(task, lists, projectId) {
  const listId = task?.tasklistId ?? task?.tasklist?.id;
  const list = lists?.[listId];
  if (!projectId || !listId || locked(task) || locked(list) || task.deletedAt || list.deletedAt) return false;
  // Reject conflicting relationships even when the first ID happens to match the shared scope.
  return [list.id, task.tasklist?.id].every(id => id == null || String(id) === String(listId))
    && (list.projectId ?? list.project?.id) != null
    && [list.projectId, list.project?.id, task.projectId, task.project?.id, task.tasklist?.meta?.projectId]
      .every(id => id == null || String(id) === String(projectId));
}

module.exports = { locked, sharedTask };
