'use strict';

const { resolveTaskRequester } = require('./teamwork-task-request');

// A title without a project is often enough in a DM. Limit the search to the signed
// requester's own assignments and verify the owner on every returned record.
function findMyTasksByName(get, identity) {
  return {
    definition: {
      name: 'teamwork_find_my_tasks_by_name',
      description: 'Find live tasks assigned to this Slack requester by title, including subtasks and completed work. Use before asking for a project ID or link. Read a match using teamwork_get_task. Clarify ambiguous matches before writing.',
      input_schema: { type: 'object', properties: { title: { type: 'string' } }, required: ['title'], additionalProperties: false },
    },
    async execute({ title }, request) {
      const phrase = String(title || '').trim().slice(0, 160);
      if (phrase.length < 3) return { error: 'Give a more specific task title.' };
      const owner = await resolveTaskRequester(get, identity, request);
      if (!owner.person_id) return owner;
      const matches = new Map();
      let more = false;
      for (let page = 1; page <= 3; page++) {
        const params = new URLSearchParams({ searchTerm: phrase, responsiblePartyIds: owner.person_id, includeCompletedTasks: 'true',
          includeSubTasks: 'true', include: 'tasklists,projects', pageSize: '60', page: String(page) });
        const data = await get('/projects/api/v3/tasks.json?' + params, request);
        for (const t of data.tasks || []) {
          if (!t.name?.toLowerCase().includes(phrase.toLowerCase())
            || !t.assignees?.some(a => (!a.type || a.type === 'users') && String(a.id) === owner.person_id)) continue;
          const list = data.included?.tasklists?.[t.tasklistId || t.tasklist?.id];
          matches.set(t.id, { task_id: t.id, name: t.name, status: t.status, parent_task_id: t.parentTaskId || t.parentTask?.id || null,
            project: data.included?.projects?.[list?.projectId || list?.project?.id]?.name });
        }
        more = data.meta?.page?.hasMore === true;
        if (!more || matches.size >= 12) break;
      }
      return { matches: [...matches.values()].slice(0, 12), partial: more || matches.size > 12 };
    },
  };
}

module.exports = { findMyTasksByName };
