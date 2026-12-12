'use strict';

const { keyFor } = require('../../collaboration-store');
const { audit, hash, slackEventSnapshot } = require('../../source-attestation');
const { HOUR } = require('./policy');
const lifetime = 30 * 24 * HOUR;
const personKey = o => keyFor('affectreviews', [o.team, o.user, o.channel]);
const commands = new Map([
  ['that answer helped', 'helped'], ['that helped', 'helped'], ['your answer caused rework', 'harm'],
  ['your answer caused some rework', 'harm'], ['can you double-check that?', 'check'],
  ['that fixed it', 'repaired'], ['recheck this answer', 'check'],
  ['show my answer feedback', 'show'], ['reset my answer feedback', 'reset'],
]);
function answerReviews({store, policy, now, interest}) {
  async function remember(origin, receipt, question, kind, revision) {
    if (!origin.direct || !/^D[A-Z0-9]+$/.test(origin.channel) || !receipt?.ok || !receipt.ts) return;
    const at = now();
    await store.update(personKey(origin), prev => {
      if (prev?.items?.some(item => item.id === receipt.ts) || Number(receipt.ts) <= Number(prev?.resetTs || 0)) return null;
      const recent = (prev?.items || []).filter(item => item.at > at - lifetime);
      return { ...prev, items: [...recent, { id: receipt.ts, kind, question: question.slice(0, 5000), revision, at }].slice(-24), expires: at + lifetime };
    });
  }
  async function handle(body, attestation, { allowed, post, recheck, serialize }) {
    const e = body.event || {};
    const cmd = commands.get(String(e.text || '').trim().toLowerCase().replace(/[.!]$/, ''));
    if (!cmd || e.type !== 'message' || e.subtype || e.bot_id || e.app_id || e.channel_type !== 'im' || !/^D[A-Z0-9]+$/.test(e.channel || '')
      || !body.team_id || !e.user || !e.ts || attestation?.provider !== 'slack'
      || !audit(attestation).complete_chain_verified || hash(slackEventSnapshot(body)) !== attestation.source_content_commitment) return false;
    if (!e.thread_ts && !['show','reset'].includes(cmd)) return false;
    const origin = { team: body.team_id, user: e.user, channel: e.channel, direct: true, thread: e.thread_ts, inboundTs: e.ts };
    if (!await allowed(origin)) return false;
    const key = personKey(origin);
    return serialize(key, async () => {
      const at = now(), rules = policy();
      const state = await store.read(key);
      const prev = state?.expires > at ? state : {};
      const item = prev.items?.find(r => r.id === e.thread_ts && r.at > at - lifetime);
      if (!item && !['show','reset'].includes(cmd)) return false;
      if (prev.lastEvent === e.ts || Number(e.ts) <= Number(prev.resetTs || 0) || (item && Number(e.ts) <= Number(item.reviewTs || 0))) return true;
      const send = async message => { if (await allowed(origin)) await post(origin, message); };
      if (cmd === 'show') {
        const items = (prev.items || []).filter(r => r.at > at - lifetime);
        const reviewed = items.filter(r => r.verdict).length;
        const repairs = items.filter(r => r.verdict === 'harm').length;
        await send('Your private answer feedback has ' + reviewed + ' reviewed answers and ' + repairs + ' reported issues still open. Extra checking ' +
          (rules.on('trust') && prev.track?.lastMiss && at - prev.track.lastMiss < lifetime ? 'is active' : 'is at the normal level') +
          '. My feedback score for my answers to you is ' + Math.round(100 * (prev.track?.trust ?? .5)) + '/100 on a scale starting at 50' +
          '. You can reply “reset my answer feedback” to clear this history.');
        return true;
      }
      if (cmd === 'reset') {
        await store.update(key, latest => Number(latest?.lastEvent || 0) >= Number(e.ts) ? null :
          { items: [], lastEvent: e.ts, resetTs: e.ts, expires: at + lifetime });
        await send('I cleared your private answer feedback.');
        return true;
      }
      if (cmd === 'repaired' && (item.verdict !== 'harm' || !item.checked)) {
        await send('I need a reported issue and a fresh check on this answer before marking a repair confirmed.');
        return true;
      }
      if (item.verdict === 'harm' && cmd === 'helped') {
        await send('I’ve kept the repair open. After a fresh check, reply “that fixed it” if it resolved the issue.');
        return true;
      }
      if (cmd !== 'check' && (cmd === item.verdict || (cmd === 'helped' && item.verdict === 'repaired'))) return true;
      const changed = await store.update(key, latest => {
        const target = latest?.items?.find(r => r.id === item.id);
        if (!target || Number(e.ts) <= Number(target.reviewTs || 0)) return null;
        target.reviewTs = e.ts;
        const track = { ...latest.track };
        if (cmd !== 'check') {
          target.verdict = cmd;
          target.verdictAt = at;
          if (cmd === 'harm') { track.lastMiss = at; target.checked = false; }
          Object.assign(track, rules.review(track, cmd, at));
        }
        if (cmd === 'helped' || cmd === 'repaired') target.stopUntil = at + rules.stopPolishingMs;
        return { ...latest, track, lastEvent: Number(latest.lastEvent || 0) > Number(e.ts) ? latest.lastEvent : e.ts, expires: at + lifetime };
      });
      if (!changed.changed) return true;
      if ((cmd === 'helped' || cmd === 'repaired') && rules.on('pleasure')) interest(item.kind, .35 + .3 * rules.gain('pleasure'));
      if (cmd === 'check' || (cmd === 'harm' && rules.on('guilt'))) {
        const receipt = await recheck(origin, item).catch(() => false);
        if (receipt) {
          await store.update(key, latest => {
            const target = latest?.items?.find(r => r.id === item.id);
            if (!target || target.reviewTs !== e.ts) return null;
            target.checked = true;
            return latest;
          });
        } else await send('I couldn’t verify a replacement answer. The issue is still open.');
      } else if (cmd === 'harm') await send('I recorded the issue. Reply “recheck this answer” here for a fresh check.');
      else await send(cmd === 'repaired' ? 'I marked that repair confirmed.' : 'Thanks for confirming that answer helped.');
      return true;
    });
  }
  async function extraChecks(origin, question) {
    if (!origin?.direct || !policy().on('trust')) return 0;
    const value = await store.read(personKey(origin));
    const at = now(), track = value?.track;
    if (policy().on('pleasure') && value?.items?.some(item =>
      item.id === origin.thread && item.stopUntil > at && item.question === question)) return 0;
    if (!track?.lastMiss || value.expires <= at || at - track.lastMiss >= lifetime) return 0;
    return policy().trustChecks(track.trust ?? .5, 1 - (at - track.lastMiss) / lifetime);
  }
  return { remember, handle, extraChecks };
}
module.exports = { answerReviews };
