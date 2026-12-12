'use strict';

const { createHash } = require('node:crypto');
const { affectPolicy, HOUR } = require('./policy');
const { keyFor } = require('../../collaboration-store');
const { answerReviews } = require('./reviews');

function createAffectLayer({ expression, store, financial, now = Date.now, disabled, warn = console.warn }) {
  const policy = () => affectPolicy(expression?.()?.level ?? 4, disabled);
  const quarantine = new Map();
  const demand = new Map();
  const loading = new Map();
  function cacheSource(key, until, checked) {
    if (quarantine.size >= 512 && !quarantine.has(key)) quarantine.delete(quarantine.keys().next().value);
    quarantine.set(key, { until, checked });
  }
  async function sourceHeld(key) {
    const stamp = now(), cached = quarantine.get(key);
    if (cached && (cached.until > stamp || stamp - cached.checked < 30000)) return cached.until > stamp;
    let load = loading.get(key);
    if (!load) {
      load = store.read(key).then(record => {
        const until = Math.max(quarantine.get(key)?.until || 0, record?.expires || 0);
        cacheSource(key, until, stamp);
        return until;
      }).finally(() => loading.delete(key));
      loading.set(key, load);
    }
    return (await load) > now();
  }
  function interest(client, strength) {
    if (!client || client === 'knowledge') return;
    if (demand.size >= 512 && !demand.has(client)) demand.delete(demand.keys().next().value);
    demand.set(client, { at: now(), strength });
  }
  const loadKey = keyFor('affectload', 'agency-briefs');
  function turn(question, scopeNow, readSource, extraChecks = 0) {
    const rules = policy(), scope = scopeNow(), attempts = new Map(), observed = new Map();
    let repeated = 0;
    // Evidence stays inside one request. The process-wide quarantine holds only
    // opaque scope keys and expiry times, never titles, snippets or identities.
    function check(resource) {
      const current = scopeNow();
      if (!current || scope.revision !== current.revision || !current.resources.includes(resource)) throw new Error('Access changed.');
    }
    const signature = row => createHash('sha256').update(JSON.stringify([row.documentId, row.title, row.url, row.updated, row.content])).digest('hex');
    async function read(access, args, signal, fresh = false) {
      check(args.resource);
      signal?.throwIfAborted();
      const key = JSON.stringify([args.resource, args.documentId || '', String(args.search || '').trim().toLowerCase()]);
      const source = keyFor('affectsource', [scope.revision, args.resource]);
      if (rules.on('disgust') && await sourceHeld(source)) throw new Error('Source identity requires rechecking.');
      check(args.resource);
      const last = attempts.get(key);
      if (!fresh && last?.failures >= rules.retryLimit) {
        throw Object.assign(new Error('Use a different authorized source or method.'), { code: 'NORA_CHANGE_METHOD' });
      }
      if (!fresh && rules.on('calm') && last?.result !== undefined) {
        repeated++;
        return last.result;
      }
      try {
        const value = await readSource(access, args, signal);
        check(args.resource);
        signal?.throwIfAborted();
        repeated = 0;
        if (Array.isArray(value) ? value.length : value?.content) {
          for (const [id, prior] of attempts) {
            if (prior.resource === args.resource && prior.failures) attempts.delete(id);
          }
        }
        attempts.set(key, { result: value, failures: 0 });
        if (!Array.isArray(value) && value?.content && !fresh) observed.set(key, signature(value));
        return value;
      } catch (err) {
        attempts.set(key, { resource: args.resource, failures: (last?.failures || 0) + 1 });
        if (err.code === 'NORA_SOURCE_IDENTITY_MISMATCH' && rules.on('disgust')) {
          const at = now(), until = at + rules.quarantineMs;
          cacheSource(source, until, at);
          await store.update(source, prev => ({ expires: Math.max(until, prev?.expires || 0) }));
          warn('Nora quarantined a source after a verified identity mismatch', source.slice(-12));
        }
        throw err;
      }
    }
    // A consequential claim merits a fresh read before delivery. Mandatory
    // access, citation and action checks still run at every level.
    async function verify(references, signal) {
      const consequential = /\b(ship|publish|approve|sign off|release|cancel|delete|send)\b/i.test(question);
      const destructive = /\b(delete|cancel|publish|release|ship)\b/i.test(question);
      const destination = scope.audience || [];
      const shared = destination[0] === 'meeting' || /^[CG]/.test(destination[1] || '');
      const depth = Math.max(extraChecks, rules.checkDepth({ harm: consequential ? .85 : .1,
        irreversibility: destructive ? 1 : .55, reach: shared ? 1 : .65 }));
      await Promise.all(references.slice(0, depth).map(async ref => {
        const key = JSON.stringify([ref.resource, ref.documentId, '']);
        if (!observed.has(key)) return;
        const value = await read(scopeNow, { resource: ref.resource, documentId: ref.documentId }, signal, true);
        if (signature(value) !== observed.get(key)) throw new Error('Evidence changed before delivery.');
      }));
    }
    return { read, verify, cooldown: () => repeated >= rules.noGainLimit };
  }
  async function schedule(due, at) {
    const rules = policy();
    const baseline = { concurrency: 4, consolidateFirst: false };
    if (!store) return baseline;
    const load = await store.update(loadKey, prev => {
      if (prev && at <= prev.at) return null;
      return rules.workload(prev || {}, { due: due.length, capacity: 16, at });
    });
    for (const item of due) {
      const inputs = item.r.projects.length + item.r.agents.length + item.r.vaults.length;
      const interest = demand.get(item.r.id);
      const value = .35 + (interest ? interest.strength * 2 ** (-Math.max(0, at - interest.at) / (4 * HOUR)) : 0);
      item.rank = rules.priority({ next: item.next, previous: item.previous,
        value, cost: Math.min(1, .12 + .06 * inputs) }, at);
    }
    due.sort((a,b) => b.rank - a.rank || a.next - b.next);
    if (load.value?.consolidateFirst && due.length) {
      const oldest = due.reduce((a,b) => a.updated <= b.updated ? a : b);
      due.splice(due.indexOf(oldest), 1);
      due.unshift(oldest);
    }
    return load.value || baseline;
  }
  async function consolidated(at) {
    await store.update(loadKey, prev => prev && prev.lastClear < at ? { ...prev, lastClear: at, consolidateFirst: false } : null);
  }
  const feedback = answerReviews({ store, policy, now, interest });
  const reviews = { ...feedback,
    remember: (origin, receipt, question, kind, revision) => {
      if (receipt?.ok) interest(kind, .35);
      return feedback.remember(origin, receipt, question, kind, revision).catch(() => warn('Optional answer review receipt could not be saved.'));
    },
    extraChecks: (origin, question) => feedback.extraChecks(origin, question).catch(() => 0),
  };
  const social=require('./social').socialControl({expression,policy,financial});
  return { social, turn, schedule, consolidated, reviews, forecast: (prev, at) => policy().forecast(prev, at),
    outcome(previous, prediction, success, at) {
      const rules = policy(), observation = rules.observed(previous, prediction, success, at);
      return { observation, retryMs: rules.retryMinutes(observation) * 60000 };
    } };
}
module.exports = { createAffectLayer };
