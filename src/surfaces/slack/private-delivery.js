'use strict';

const { createHash } = require('node:crypto');
const { audit } = require('../../runtime/source-attestation');

// Bind the signed request to one audience before accepting delayed work. A
// delivery failure, restart or policy change must never expand that audience.
function privateDelivery({ audience, revision, bot, financial, approved, send,
  warn = reason => console.warn('Deferred Slack delivery withheld:', reason) }) {
  async function fingerprint({ team, channel, thread_ts, requester }) {
    if (!/^T[A-Z0-9]+$/.test(team || '') || !/^[CGD][A-Z0-9]+$/.test(channel || '')
      || !/^[UW][A-Z0-9]+$/.test(requester || '')
      || (!(channel.startsWith('D') && thread_ts === null) && !/^\d+\.\d+$/.test(thread_ts || ''))) return null;
    const origin = { team, channel, user:requester, direct:channel.startsWith('D') };
    const members = await audience(origin, bot());
    const grant = revision(origin);
    if (!grant || !members.includes(requester) || (origin.direct && members.length !== 1)) return null;
    return createHash('sha256').update(JSON.stringify([origin,thread_ts,grant,[...members].sort()])).digest('hex');
  }
  async function bind(origin, source) {
    const s = source?.source_snapshot, e = s?.event;
    if (origin.kind !== 'slack' || source?.provider !== 'slack' || !audit(source).complete_chain_verified
      || !e || e.channel !== origin.channel || e.user !== origin.requester || e.bot_id || e.app_id
      || (e.thread_ts || (e.channel_type === 'im' ? null : e.ts)) !== origin.thread_ts
      || (e.channel_type === 'im') !== e.channel.startsWith('D'))
      throw new Error('No verified Slack destination for this job.');
    const target = { ...origin, team:s.team_id, request_ts:e.ts };
    const binding = await fingerprint(target);
    if (!binding) throw new Error('I could not verify this audience. Please ask in your private DM.');
    return { ...target, binding };
  }
  async function dispatch(job, text) {
    const o = job.origin;
    try {
      if (!await authorized(o)) return {state:'withheld'};
      let withheld = false;
      if (!text || /<[@!]/.test(text) || (financial(text) && !(o.channel.startsWith('D') && approved(o.requester)))) {
        withheld = true;
        text = 'I withheld the result because I could not safely share it here.';
      }
      const taskThread = o.channel.startsWith('D') && job.connection_id === require('../../integrations/teamwork-subtask-move').NATIVE_CONNECTION;
      const r = await send(o.channel, text, taskThread ? o.thread_ts || null : null);
      if (r?.ok && r.channel === o.channel && r.ts) return {state:withheld?'withheld':'delivered',ts:r.ts};
      if (r?.ok === false && r.retry_safe && r.error === 'ratelimited') return {state:'retry'};
    } catch { /* Never log provider errors, URLs, identities or result text. */ }
    warn('unverified destination or receipt');
    return {state:'unconfirmed'};
  }
  async function deliver(job, text) {
    return (await dispatch(job,text)).state === 'delivered';
  }
  async function authorized(origin) {
    return Boolean(origin?.kind==='slack' && origin.binding && origin.binding===await fingerprint(origin));
  }
  return { bind, deliver, dispatch, authorized };
}
module.exports = { privateDelivery };
