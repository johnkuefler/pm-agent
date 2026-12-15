'use strict';

const { randomBytes } = require('node:crypto');
const { setTimeout: wait } = require('node:timers/promises');
const { keyFor } = require('../../runtime/collaboration-store');
const { signedActor } = require('./drive-pdfs');
const { definition, preview, apply, ReviewError } = require('../../integrations/teamwork-rollover');
const { NATIVE_CONNECTION } = require('../../integrations/teamwork-subtask-move');

const jobName = 'teamwork_apply_project_rollover';
const isRollover = job => job.connection_id === NATIVE_CONNECTION && job.tool_name === jobName;
const stale = 'That project review is expired, already used or unavailable. Request a new preview.';
const key = o => keyFor('rollover', [o.team, o.requester, o.channel, o.thread_ts]);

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

function projectRollover({ access, store, get, send, approved, bind, queue, now = Date.now, sleep = wait }) {
  const turns = new WeakMap();
  async function member(o) {
    const users = await access.verifiedStaff([o.requester], o.team);
    return users?.[0]?.person?.id;
  }

  async function inbound(e, source) {
    if (e.type !== 'message' || !e.channel?.startsWith('D') || e.subtype || e.edited || e.files?.length
      || !signedActor(e, source)) return;
    const origin = { kind: 'slack', requester: e.user, channel: e.channel, thread_ts: e.thread_ts || null };
    const match = /^(Confirm|Cancel) rollover ([a-f0-9]{12})$/i.exec((e.text || '').trim());
    if (!match) {
      turns.set(source, { origin });
      return;
    }
    try {
      const o = await bind(origin, source);
      const cancel = match[1].toLowerCase() === 'cancel';
      const claim = await store.update(key(o), p => p?.state === 'review' && p.code === match[2].toLowerCase()
        && p.binding === o.binding && p.expires > now() && Number(o.request_ts) > Number(p.ts)
        ? { ...p, state: cancel ? 'cancelled' : 'queued', confirmation: o.request_ts } : null);
      if (!claim.changed) return stale;
      if (cancel) return 'Cancelled. No project changes queued.';
      await queue({ origin: o, connectionId: NATIVE_CONNECTION, toolName: jobName,
        args: { code: claim.value.code }, label: 'Teamwork project changes' });
      return 'Queued the reviewed changes. I’ll report the verified results here.';
    } catch {
      return 'I couldn’t confirm the queue result. Check the project before trying again.';
    }
  }

  async function prepare(ctx, source, input, request) {
    try {
      const o = await bind(ctx.origin, source);
      const plan = await preview(path => get(path, request), input, await member(o), approved(o.requester));
      if (!plan.steps.length) return 'The shared Table already matches. No changes needed.';
      const code = randomBytes(6).toString('hex');
      const result = await store.update(key(o), p => p && p.expires > now()
        && (p.state === 'queued' || p.state === 'running' || Number(p.ts) >= Number(o.request_ts))
        ? null : { state: 'review', code, plan, ts: o.request_ts, binding: o.binding, expires: now() + 900000 });
      if (!result.changed) return 'A newer review or an active project job already exists. Check its status first.';
      return ['Review for ' + plan.title + ' (' + input.project_id + ')', ...plan.steps,
        'Nothing in this review has run. Within 15 minutes reply here with `Confirm rollover ' + code +
        '` or `Cancel rollover ' + code + '`.'].join('\n');
    } catch (error) {
      return error instanceof ReviewError ? error.message : 'I couldn’t verify the project review. No rollover queued.';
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
      await store.update(key(o), p => p?.code === args.code ? { ...p, state: 'finished', verified: !!result?.verified } : null);
    }
  }
  return { inbound, attach, execute, review: source => turns.get(source)?.review };
}

module.exports = { projectRollover, isRollover };
