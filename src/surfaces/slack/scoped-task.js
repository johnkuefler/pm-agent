'use strict';

const axios = require('axios');
const { keyFor } = require('../../runtime/collaboration-store');
const { validateTaskSchedule, resolvePeople } = require('../../integrations/teamwork-task-request');
const { decision: taskDecision } = require('./teamwork-reply');
const { taskLink } = require('./verified-task-reply');
const { buildTaskIntake } = require('./task-intake');

function scopedTasks({ db, store, get, send, loadMarkers, mutateMarkers, identity, financial, post = axios.post }) {
  return async function handle({ origin, scopeNow, text, publish,decision }) {
    const scope = scopeNow();
    const key = keyFor('taskdraft', [origin.team, origin.channel, origin.thread || '', origin.user]);
    const saved = await store.read(key);
    const draft = saved?.expires > Date.now() && saved.revision === scope?.revision ? saved : null;
    const explicit = decision?.route==='new_task';
    if (!scope?.actions.includes('task') || (!explicit && !draft)) return false;
    const current = () => scopeNow()?.revision === scope.revision;
    const reply = async msg => { if (current() && !financial(msg)) await publish(msg); };
    const stop = () => store.update(key, () => ({ expires: 1 }));
    if (/^(?:no|cancel|never mind)[.! ]*$/i.test(text)) { await stop(); await reply('Cancelled the task draft.'); return true; }
    const answer = taskDecision(text);
    if (draft?.pending && answer && !answer.kind && !answer.cancel) {
      if (!draft.presented || (!origin.direct && !(Number(draft.presentedTs) > Number(draft.ts)))) {
        await reply('Please request the task preview again.'); return true;
      }
      if (!origin.direct && !(Number(origin.inboundTs) > Number(draft.presentedTs))) return true;
      if (db && origin.direct && !await require('./conversation-audit').followsProposal(db,origin.channel,origin.user,draft.ts,origin.inboundTs)) {
        await stop();
        return false;
      }
      const requester = await identity(origin.user);
      if (!requester || requester.id !== origin.user || requester.deleted || requester.isBot || requester.isAppUser) {
        await reply('I could not verify the requester.'); return true;
      }
      const ensure = () => { if (!current()) throw new Error('Revoked'); };
      const tools = buildTaskIntake({ channel: origin.channel, thread: origin.thread, user: origin.user, identity: requester,
        loadMarkers, mutateMarkers, get: (...args) => { ensure(); return get(...args); },
        send: (...args) => { ensure(); return send(...args); } });
      const result = await tools.tools.find(t => t.definition.name === 'teamwork_create_task').execute(draft.pending, { signal: AbortSignal.timeout(18000) });
      if (result.ok && result.verified) { await stop(); await reply('Created and verified ' + taskLink(result.url,result.name) + '.'); }
      else await reply(result.error || 'I could not verify task creation.');
      return true;
    }
    if (draft?.pending && !explicit) {
      await stop();
      return false;
    }
    if (draft && !explicit && decision?.route!=='followup') { await stop(); return false; }
    const projects = scope.resources.map(r => scope.catalog[r]).filter(r => r.type === 'teamwork');
    if (!projects.length) { await reply('This conversation has no authorized Teamwork project.'); return true; }
    const requests = [...(!explicit && draft ? draft.requests : []), text].slice(-5);
    // The model can draft fields. Only a later signed turn from the same actor can run the native write.
    const response = await post('https://api.anthropic.com/v1/messages', { ...require('../../runtime/models').claude('conversation'), max_tokens: 500,
      system: 'Parse an explicitly requested task. Use only supplied facts. Return JSON {project_id,tasklist_id,name,assignee_names,start_date,due_date,estimate_minutes,question}. Use null for missing fields. Select a project/list only from the supplied bindings. An empty assignee list means the requester. Use literal full names from the request for assignee_names. Ask for a full name if necessary. Never ask for or show internal IDs. Do not invent dates or estimates.',
      messages: [{ role: 'user', content: JSON.stringify({ requests, projects: projects.map(r => ({ name: r.title, project_id: r.projectId, lists: r.tasklists || {} })) }) }],
    }, { headers: { 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' }, timeout: 10000 });
    const replyText = response.data.content.filter(block => block.type === 'text').map(block => block.text).join('');
    const fenced = replyText.match(/\x60{3}(?:json)?\s*(\{[\s\S]*?\})\s*\x60{3}/i);
    const raw = JSON.parse(fenced ? fenced[1] : replyText.trim());
    const project = projects.find(p => String(p.projectId) === String(raw.project_id));
    const list = project?.tasklists?.[String(raw.tasklist_id)];
    let pending = null;
    const names = raw.assignee_names ?? (raw.assignee_ids?.length === 0 ? [] : null);
    let assignees = [];
    if (project && typeof list === 'string' && raw.name?.trim() && Array.isArray(names) && !raw.question) {
      try {
        const schedule = validateTaskSchedule(raw);
        if (names.every(name => typeof name === 'string' && name.trim() &&
          requests.some(r => r.toLowerCase().includes(name.toLowerCase())))) {
          assignees = await resolvePeople(get,names.map(name => ({name})),{signal:AbortSignal.timeout(8000)});
        }
        if (assignees.length===names.length && assignees.every(p=>p.person_id)) pending = { ...schedule, name: raw.name.trim().slice(0, 250), project_id: String(project.projectId),
          tasklist_id: String(raw.tasklist_id), assignee_ids: assignees.map(p=>p.person_id) };
        else raw.question = 'Which teammate should I assign this to? Please use their full name.';
      } catch {}
    }
    const preview = pending ? [pending.name, project.title + ' / ' + list,
      'Assigned to ' + (assignees.map(p=>p.name).join(', ') || 'you'), pending.start_date + ' to ' + pending.due_date,
      pending.estimate_minutes + ' minutes', 'Create this task?'].join('\n') :
      String(raw.question || 'Which project, task list, title, assignee, start date, due date and estimate should I use?').slice(0, 500);
    if (!current() || financial(preview)) return true;
    const row = await store.update(key, () => ({ requests, pending, presented: false, ts:origin.inboundTs, revision: scope.revision, expires: Date.now() + 3600000 }));
    const receipt = await publish(preview);
    if (receipt?.ok && pending) await store.update(key, r => r.version === row.value.version ? { ...r, presented: true, presentedTs: receipt.ts } : null);
    return true;
  };
}
module.exports = { scopedTasks };
