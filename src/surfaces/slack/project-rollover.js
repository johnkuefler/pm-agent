'use strict';

const { randomBytes } = require('node:crypto');
const { setTimeout: wait } = require('node:timers/promises');
const { keyFor } = require('../../runtime/collaboration-store');
const { signedActor } = require('./drive-pdfs');
const { decision, followsReview } = require('./teamwork-reply');
const { amendment, revise, taskRevision, directTasks } = require('./private-review');
const { definition, preview, apply, ReviewError, displayName } = require('../../integrations/teamwork-rollover');
const { NATIVE_CONNECTION } = require('../../integrations/teamwork-subtask-move');

const jobName = 'teamwork_apply_project_rollover';
const isRollover = job => job.connection_id === NATIVE_CONNECTION && job.tool_name === jobName;
const stale = 'I couldn’t match that reply to a current project request. I haven’t started anything new.';
const key = o => keyFor('rollover', [o.team, o.requester, o.channel, o.thread_ts]);
const retention = 7 * 86400000;
const uncertain = 'I couldn’t verify whether the work started. I won’t send it twice.';
const conflict = 'There’s a newer review or work already in progress. I didn’t start a second copy.';

// Retain the proposal independently of the short-lived, single-use approval.
async function saveReview(store, o, plan, now, draftVersion, start, refreshVersion) {
  if (!plan.steps.length) return 'The shared Table already matches. No changes needed.';
  if (plan.scope?.verifyOnly && !plan.moves && !plan.columns && !plan.input.monthly_usd) return plan.steps.join('\n');
  const code = randomBytes(6).toString('hex');
  const question = [plan.title, ...plan.steps, 'Should I go ahead?'].join('\n');
  const result = await store.update(key(o), p => {
    if (refreshVersion !== undefined && (p?.version !== refreshVersion || p.state !== 'review')) return null;
    if (draftVersion !== undefined) {
      if (p?.state !== 'draft' || p.version !== draftVersion || p.binding !== o.binding || p.ts !== o.request_ts) return null;
    } else if (p && p.expires > now() && (['queued','running'].includes(p.state) || Number(p.ts) >= Number(o.request_ts))) return null;
    return { state:start ? 'queued' : 'review',code,plan,ts:o.request_ts,binding:o.binding,
      ...(start ? {confirmation:o.request_ts,expires:now()+900000} : {question,approveUntil:now()+900000,expires:now()+retention}) };
  });
  if (!result.changed) return conflict;
  return start ? start(o,result.value) : question;
}

function taskDetails(plan) {
  return [plan.title, plan.moves && 'Move ' + plan.moves.map(t=>t.id).join(', '),
    plan.deletions && 'Keep ' + [...new Set(plan.deletions.map(t=>t.keeper))].join(', '),
    plan.deletions && 'Delete ' + plan.deletions.map(t=>t.id).join(', ')].filter(Boolean).join('\n');
}

function clarification(text, draft, change) {
  if (change.unavailable) return 'I couldn’t read that update. I haven’t made any changes.';
  if (change.intent === 'tasks' || /\b(tasks?|backlog|duplicates?|recur\w*)\b/i.test(text))
    return 'Which of the selected tasks should I use?';
  if (draft.plan.input.monthly_usd && /\b(total|amount|budget|dollars?)\b|\$/i.test(text))
    return 'What monthly dollar amount should I use?';
  if (draft.needsClarification) {
    const input = draft.plan.input;
    return 'I have ' + [input.delete_duplicate_ids && input.delete_duplicate_ids.length + ' duplicates',
      input.move_task_ids && input.move_task_ids.length + ' selected moves', input.monthly_usd && 'a monthly budget',
      input.copy_shared_columns && 'the shared Table layout'].filter(Boolean).join(', ') + '. Which parts should I keep?';
  }
  return 'What would you like me to change?';
}

// A cleanup checks several related resources per task. Leave room under the shared
// provider quota, retry throttled reads once, and never replay a write.
function pacedClient(get, send, signal, now, sleep) {
  let next = 0;
  async function pace() {
    signal.throwIfAborted();
    if (now() < next) await sleep(next - now(), undefined, { signal });
    signal.throwIfAborted();
    next = now() + 550;
  }
  return {
    async read(path) {
      await pace();
      try { return await get(path, { signal }); }
      catch (error) {
        if (error.response?.status !== 429) throw error;
        const seconds = Number(error.response.headers?.['retry-after']) || 60;
        if (seconds < 1 || seconds > 120) throw error;
        await sleep(seconds * 1000, undefined, { signal });
        await pace();
        return get(path, { signal });
      }
    },
    async write(method, path, body) {
      await pace();
      return send(method, path, body, { signal });
    },
  };
}

function projectRollover({ access, store, get, send, approved, bind, queue, now = Date.now, sleep = wait,
  interpret=amendment, financial=()=>false, botId=()=>null, history, thread }) {
  const turns = new WeakMap();
  async function member(o) {
    const users = await access.verifiedStaff([o.requester], o.team);
    return users?.[0]?.person?.id;
  }

  async function start(o, record) {
    try {
      await queue({ origin:o, connectionId:NATIVE_CONNECTION, toolName:jobName,
        args:{code:record.code}, label:'Teamwork project changes' });
      const title = displayName({name:record.plan.title, id:record.plan.input.project_id});
      return 'I’m working on ' + (financial(title) && !approved(o.requester) ? 'the project' : title) +
        ' now. I’ll let you know when I’ve checked the changes.';
    } catch {
      // A failed response can follow a successful insert. Do not resubmit.
      await store.update(key(o), p => p?.state==='queued' && p.code===record.code
        ? {...p,queueUnverified:true} : null).catch(()=>{});
      return uncertain;
    }
  }

  async function inbound(e, source) {
    if (e.type !== 'message' || !e.channel?.startsWith('D') || e.subtype || e.edited || e.files?.length
      || !signedActor(e, source)) return;
    const origin = { kind: 'slack', requester: e.user, channel: e.channel, thread_ts: e.thread_ts || null };
    const answer = decision(e.text);
    turns.set(source, { origin });
    if (answer?.kind === 'time') return;
    const retry = /^(?:please )?try again[.!]*$/i.test(e.text?.trim());
    if (!answer && !retry) return continueReview(e, source, origin);
    if (answer?.invalid) return stale;
    try {
      const k = key({...origin,team:source.source_snapshot.team_id});
      const p = await store.read(k);
      if (!p || p.expires <= now()) return answer?.code ? stale : undefined;
      const restore = p.state==='review' && !p.question && !answer?.code && !answer?.cancel;
      if (retry && !restore) return continueReview(e,source,origin);
      if (restore) {
        if (!(await followsReview(e,p,botId(),history,thread,true))) return;
        const o = await bind(origin,source);
        if (p.binding!==o.binding || (p.plan.input.monthly_usd && !approved(o.requester))) return stale;
        return prepare({origin},source,p.plan.input,{signal:AbortSignal.timeout(45000)},undefined,p.plan.scope,p.version);
      }
      if (answer.code && answer.code !== p.code) return stale;
      if (!answer.code && !(await followsReview(e,p,botId(),history,thread))) return;
      const o = await bind(origin,source);
      if (p.binding !== o.binding || Number(o.request_ts) <= Number(p.ts)
        || (p.plan.input.monthly_usd && !approved(o.requester))) return stale;
      if (p.state==='queued' && p.queueUnverified) return uncertain;
      if (['queued','running'].includes(p.state)) return 'That work is already in progress. I won’t start it twice.';
      if (p.state === 'finished') return p.receipt && (!financial(p.receipt) || approved(o.requester)) ? p.receipt : stale;
      if (p.state !== 'review') return stale;
      if (!answer.cancel && (p.approveUntil ?? p.expires) <= now()) {
        // An expired command can request a fresh read, never an unreviewed write.
        return prepare({origin},source,p.plan.input,{signal:AbortSignal.timeout(45000)},undefined,p.plan.scope,p.version);
      }
      const claim = await store.update(k, current => current?.state === 'review' && current.code === p.code
        && current.version === p.version && current.binding === o.binding
        && (answer.cancel || (current.approveUntil ?? current.expires) > now())
        ? { ...current, state:answer.cancel ? 'cancelled' : 'queued', confirmation:o.request_ts, expires:now()+900000 } : null);
      if (!claim.changed) return stale;
      if (answer.cancel) return 'I’ll leave the project as it is.';
      return start(o,claim.value);
    } catch {
      return 'I couldn’t verify that reply. I haven’t started anything new.';
    }
  }

  async function continueReview(e, source, origin) {
    const k=key({...origin,team:source.source_snapshot.team_id});
    const p=await store.read(k).catch(()=>null);
    if (p && p.expires>now() && ['running','queued','finished'].includes(p.state)
      && /^(?:nothing (?:has )?changed|did (?:it|that) (?:run|work|finish)|are you done|what(?:’s|'s| is) the status)[?.!]*$/i.test(e.text?.trim())) {
      const o = await bind(origin,source).catch(()=>null);
      if (!o || o.binding!==p.binding) return stale;
      if (p.state==='queued' && p.queueUnverified) return uncertain;
      if (p.state!=='finished') return 'I’m still working on it. I’ll post the result here.';
      return p.receipt && (!financial(p.receipt) || approved(o.requester)) ? p.receipt : stale;
    }
    if (!p || !['review','draft'].includes(p.state) || p.expires<=now() || Number(e.ts)<=Number(p.ts)
      || !e.text || e.text.length>1800) return;
    try {
      const o=await bind(origin,source);
      if(o.binding!==p.binding || (p.plan.input.monthly_usd && !approved(o.requester)))return;
      if(p.state==='review' && /^(?:show (?:me )?(?:the )?)?task ids[.?!]?$/i.test(e.text.trim())){
        const details=taskDetails(p.plan);
        return financial(details)&&!approved(o.requester) ? stale : details;
      }
      const direct=directTasks(e.text,p.plan.input);
      // A project-free imperative only refers to this selection while the same
      // conversation is still current. After a topic switch, show the names first.
      const immediate=!!direct && p.state==='review' && p.expires-now() > retention-86400000
        && await followsReview(e,p,botId(),history,thread,!p.question);
      const change=direct || await interpret({text:e.text,input:p.plan.input,title:p.plan.title,needsClarification:p.needsClarification})
        .catch(()=>({intent:'clarify',unavailable:true}));
      if(change.intent==='other')return;
      const selection=change.intent==='tasks' && taskRevision(p.plan.input,change,e.text,p.needsClarification,p.plan.scope);
      const input=change.intent==='refresh' && !p.needsClarification && change.monthly==null && !change.omit?.length ? p.plan.input :
        change.intent==='revise' ? revise(p.plan.input,change,e.text) : selection?.input;
      const scope=selection?.scope || p.plan.scope;
      // Revoke the old approval before doing slower reads. A racing confirmation
      // or newer correction wins only by claiming this exact state first.
      const draft=await store.update(k,current=>current?.version===p.version && current.binding===o.binding
        && current.state===p.state && current.expires>now() ? {
          state:change.intent==='hold'?'cancelled':'draft',ts:o.request_ts,binding:o.binding,
          plan:{title:p.plan.title,input:input||p.plan.input,scope},needsClarification:!input,expires:now()+retention
        }:null);
      if(!draft.changed)return conflict;
      if(change.intent==='hold')return 'I’ll leave the project as it is.';
      if(!input)return clarification(e.text,p,change);
      return prepare({origin},source,input,{signal:AbortSignal.timeout(45000)},draft.value.version,scope,undefined,immediate);
    }catch{
      return 'I couldn’t check the project. I haven’t made any changes.';
    }
  }

  async function prepare(ctx, source, input, request, draftVersion, scope, refreshVersion, immediate=false) {
    try {
      const o = await bind(ctx.origin, source);
      const plan = await preview(path => get(path, request), input, await member(o), approved(o.requester), scope);
      if ((await bind(ctx.origin,source)).binding!==o.binding ||
          ((input.monthly_usd || financial([plan.title,...plan.steps].join('\n'))) && !approved(o.requester))) return stale;
      return await saveReview(store,o,plan,now,draftVersion,immediate ? start : undefined,refreshVersion);
    } catch (error) {
      return error instanceof ReviewError ? error.message : 'I couldn’t verify those changes in Teamwork. I haven’t started them.';
    }
  }

  function attach(defs, executors, source) {
    const ctx = turns.get(source);
    if (!ctx) return;
    const schema = structuredClone(definition);
    if (!approved(ctx.origin.requester)) {
      delete schema.input_schema.properties.monthly_usd;
      delete schema.input_schema.properties.start_date;
      schema.description = 'Review named open task moves to another project list, cleanup of duplicates with matching monthly series, or shared Table columns. No budget access. Include all requested sections in one preview.';
    }
    defs.push(schema);
    executors[definition.name] = async (args, request) => {
      ctx.pending ??= prepare(ctx, source, args, request);
      ctx.review = await ctx.pending;
      return 'The server will show the requester the exact project review or validation result. No rollover changes have run.';
    };
  }

  async function execute({ origin: o, args }, timeoutMs) {
    const claim = await store.update(key(o), p => p?.state === 'queued' && p.code === args.code
      && p.binding === o.binding && p.confirmation === o.request_ts && p.expires > now()
      ? { ...p, state: 'running' } : null);
    if (!claim.changed) return { verified: false, message: stale };
    const plan = claim.value.plan;
    const signal = AbortSignal.timeout(Math.min(timeoutMs || 420000, 420000));
    const { read, write } = pacedClient(get, send, signal, now, sleep);
    const lock = keyFor('rolloverlock', plan.input.project_id);
    const acquired = await store.update(lock, p => p?.expires > now() ? null : { expires: now() + 450000, code: args.code });
    let result;
    try {
      result = acquired.changed ? await apply(read, write, plan, await member(o), approved(o.requester))
        : { verified: false, message: 'Another rollover is running on this project. Check its result before requesting a new review.' };
      return result;
    } finally {
      if (acquired.changed) await store.update(lock, p => p?.code === args.code ? { expires: now() } : null);
      await store.update(key(o), p => p?.code === args.code ? { ...p, state: 'finished', verified: !!result?.verified, receipt: result?.message || null } : null);
    }
  }
  return { inbound, attach, execute, review: source => turns.get(source)?.review };
}

module.exports = { projectRollover, isRollover, saveReview };
