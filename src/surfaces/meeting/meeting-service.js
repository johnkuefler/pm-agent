'use strict';

const { keyFor } = require('../../runtime/collaboration-store');
const { zoomLink } = require('../../integrations/zoom-meetings');
const DAY = 86400000;
const DONE = new Set(['ended', 'cancelled', 'failed']);
const STATUS = { joining_call: 'bot_requested', in_waiting_room: 'waiting_for_admission',
  in_call_not_recording: 'in_call', in_call_recording: 'in_call', call_ended: 'ended', done: 'ended', fatal: 'failed' };

function meetingService({ store, zoom, join, recoverBot, observe, leave, onMute, notify, authorized, permitted = authorized, ready, now = Date.now }) {
  const lock = new Map();
  const expiry = () => now() + 30 * DAY;
  const change = (key, fn) => store.update(key, m => m && fn(m));
  function serial(key, fn) {
    const work = (lock.get(key) || Promise.resolve()).catch(() => {}).then(fn);
    lock.set(key, work);
    return work.finally(() => { if (lock.get(key) === work) lock.delete(key); });
  }
  const roomKey = id => keyFor('room', [process.env.NORA_ZOOM_ACCOUNT_ID || 'default', id]);
  async function request({ requestId, origin, topic, url, mode = 'conversation', scheduledAt = null, resources = [] }) {
    if (!authorized(origin)) throw new Error('Meeting access is unavailable here.');
    const working=origin.pmProject&&origin.calendar&&origin.meetingOnly&&scheduledAt;
    const parsed = url ? (working?require('../../runtime/pm/sessions').meetLink(url):zoomLink(url)) : null;
    if (url && !parsed) throw new Error('Use a Zoom participant link.');
    if (!url && !ready()) throw new Error('The Zoom host is not configured for calls without a host present.');
    const requestKey = keyFor('request', [origin.team, requestId]);
    const key = keyFor('meeting', [origin.team, requestId]);
    return serial(requestKey, async () => {
      const reservation = await store.update(requestKey, current => current ? null : { key, expires: expiry() });
      const original = reservation.value;
      if (!reservation.changed && await store.read(original.key)) return original.key;
      let ownerKey = original.key;
      if (parsed) {
        // Ended occurrences release the identity. Different URL parameters do not create another bot.
        const occurrenceAt = scheduledAt ? Date.parse(scheduledAt) : now();
        const entry = (await store.update(roomKey(parsed.id), current => {
          const occurrences = (current?.occurrences || []).filter(item => !item.closed && item.expires > now());
          const match = occurrences.find(item => scheduledAt && item.scheduledAt
            ? item.scheduledAt === scheduledAt : Math.abs(item.at - occurrenceAt) < 4 * 3600000);
          if (!match) occurrences.push({ key: ownerKey, at: occurrenceAt, scheduledAt, expires: Math.max(occurrenceAt, now()) + DAY });
          return { occurrences, selected: match?.key || ownerKey, expires: Math.max(expiry(), occurrenceAt + DAY) };
        })).value;
        ownerKey = entry.selected;
      }
      if (ownerKey !== original.key) {
        // An explicit Slack invitation can claim the calendar's existing participant. Only the
        // new requester's meeting-safe scope will be used when its media reconnects.
        if (!origin.calendar) {
          const adoption = await change(ownerKey, m => m.origin.calendar && !DONE.has(m.state) ? {
            ...m, origin, topic: String(topic || 'Conversation with Nora').slice(0, 160), resources: resources.slice(0, 8),
            mode, muted: m.explicitMute || m.quietUntil ? m.muted : mode === 'listen'
          } : null);
          if (adoption.changed && adoption.value.bot) await onMute(adoption.value.bot, adoption.value.muted);
        }
        await store.update(requestKey, r => ({ ...r, key: ownerKey }));
        return ownerKey;
      }
      await store.update(ownerKey, current => current ? null : { origin, topic: String(topic || 'Conversation with Nora').slice(0, 160),
        room: parsed, mode, muted: mode === 'listen', state: parsed ? 'room_created' : 'requested',
        created: now(), expires: expiry(), scheduledAt, resources: resources.slice(0, 8) });
      return ownerKey;
    });
  }
  async function advance(key) {
    return serial(key, async () => {
      let m = await store.read(key);
      if (!m || m.ending || DONE.has(m.state) || !authorized(m.origin)) return;
      if (m.state === 'requested') {
        if (!ready()) return;
        const claim = await change(key, cur => cur.state === 'requested' && !cur.creating ? { ...cur, creating: now() } : null);
        let room;
        if (claim.changed) {
          const budget = await store.update(keyFor('capacity', process.env.NORA_ZOOM_HOST || 'default'), r => {
            const slots = (r?.slots || []).filter(s => s.until > now());
            const requests = (r?.requests || []).filter(s => s.at > now() - 3600000);
            if (slots.length >= (Number(process.env.NORA_ZOOM_HOST_CAPACITY) || 1) ||
              requests.filter(s => s.user === m.origin.user).length >= 6) return null;
            return { slots: [...slots, { key, until: expiry() }], requests: [...requests, { user: m.origin.user, at: now() }], expires: expiry() };
          });
          if (!budget.changed) {
            await change(key, cur => ({ ...cur, state: 'failed', issue: 'The host or requester has reached the call limit.' }));
            await notify(key); return;
          }
          try { room = await zoom.create(m.topic, key); }
          catch (e) {
            if (e.response?.status >= 400 && e.response.status < 500) await change(key, cur => ({ ...cur, state: 'failed', issue: 'Zoom rejected room creation.' }));
            else await change(key, cur => ({ ...cur, issue: 'Confirming whether Zoom created the room.' }));
            await notify(key);
            return;
          }
        } else {
          if (now() - claim.value.creating < 15000) return;
          room = await zoom.recover(key);
          if (!room) return;
        }
        await change(key, cur => ({ ...cur, room, state: room.hostReady ? 'room_created' : 'failed',
          issue: room.hostReady ? null : 'The Zoom host policy prevents joining before the host.' }));
        await store.update(roomKey(room.id), cur => ({ occurrences: [...(cur?.occurrences || []).filter(o => o.key !== key),
          { key, at: now(), expires: now() + DAY }], expires: expiry() }));
        m = await store.read(key);
      }
      if (m.state !== 'room_created' || !authorized(m.origin)) return;
      const claim = await change(key, cur => cur.state === 'room_created' && !cur.joining ? { ...cur, joining: now() } : null);
      let bot;
      if (claim.changed) {
        try { bot = await join(m, key); }
        catch (e) {
          const rejected = e.response?.status >= 400 && e.response.status < 500;
          await change(key, cur => ({ ...cur, joining: rejected ? null : cur.joining,
            retryAfter: now() + 60000, issue: rejected ? 'The room exists. Nora could not join.' : 'Checking whether Nora was admitted.' }));
          await notify(key);
          return;
        }
      } else {
        if (!claim.value.joining || now() - claim.value.joining < 15000) return;
        bot = await recoverBot(m, key);
        if (!bot) return;
      }
      await store.update(keyFor('bot', bot), cur => cur ? null : { key, expires: expiry() });
      await change(key, cur => ({ ...cur, bot, state: 'bot_requested', issue: null }));
      await notify(key);
    });
  }
  async function status(bot, code, at) {
    const stage = STATUS[code];
    const mapping = await store.read(keyFor('bot', bot));
    if (!stage || !mapping) return;
    const { key } = mapping;
    const ts = Date.parse(at) || now();
    const result = await change(key, m => DONE.has(m.state) || (m.providerAt || 0) > ts ? null :
      { ...m, state: stage, providerAt: ts, providerCode: code });
    if (!result.changed) return;
    if (DONE.has(stage)) await onMute(bot, true);
    if (DONE.has(stage) && result.value.room) await store.update(roomKey(result.value.room.id), r => r && ({
      ...r, occurrences: r.occurrences.filter(o => o.key !== key) }));
    if (DONE.has(stage)) await store.update(keyFor('capacity', process.env.NORA_ZOOM_HOST || 'default'), r => r && ({ ...r, slots: r.slots.filter(s => s.key !== key) }));
    await notify(key);
  }
  async function control(key, action, actor) {
    const m = await store.read(key);
    if (!m || !permitted(m.origin) || (action === 'unmute' && !authorized(m.origin)) || (actor && (actor.user !== m.origin.user || actor.team !== m.origin.team ||
      actor.channel !== m.origin.channel))) throw new Error('This meeting control belongs to its requester.');
    if (DONE.has(m.state) || !m.bot) throw new Error('Nora is not connected to this meeting.');
    if (action === 'end') {
      const claim = await change(key, r => r.ending ? null : { ...r, ending: now() });
      if (!claim.changed) return;
      await onMute(m.bot, true);
      try { await leave(m.bot); }
      catch { await change(key, r => ({ ...r, issue: 'Checking whether Nora left the call.', retryLeave: now() + 30000 })); await notify(key); return; }
      await change(key, r => DONE.has(r.state) ? null : { ...r, issue: 'Nora is leaving the call.' });
      await notify(key);
    } else if (action === 'mute' || action === 'unmute') {
      const muted = action === 'mute';
      await change(key, cur => ({ ...cur, muted, explicitMute: true, quietUntil: null }));
      await onMute(m.bot, muted);
      await notify(key);
    } else throw new Error('Unknown meeting control.');
  }
  async function cancelCalendar(eventId, keep, onlyKey) {
    for (const { key, value } of await store.scan('meeting')) {
      if ((onlyKey && onlyKey !== key) || value?.origin?.calendarEvent !== eventId || !value.origin.calendar || DONE.has(value.state) ||
        (keep && value.scheduledAt === keep.scheduledAt && value.room?.id === keep.roomId)) continue;
      await serial(key, async () => {
        const revoked = await change(key, m => m.origin.calendar && !DONE.has(m.state) ? { ...m, ending: now(), muted: true } : null);
        if (!revoked.changed) return;
        let bot = revoked.value.bot;
        if (!bot && revoked.value.joining) bot = await recoverBot(revoked.value, key);
        if (!bot && revoked.value.joining) return;
        if (bot) { await onMute(bot, true); await leave(bot); }
        await change(key, m => ({ ...m, state: 'cancelled', bot }));
        if (value.room) await store.update(roomKey(value.room.id), r => r && ({ ...r, occurrences: r.occurrences.filter(o => o.key !== key) }));
      });
    }
  }
  async function tick(signal) {
    for (const { key, value } of await store.scan('meeting')) {
      signal?.throwIfAborted();
      if (!value) continue;
      if (value.origin.calendar && value.ending && !DONE.has(value.state)) { await cancelCalendar(value.origin.calendarEvent, null, key); continue; }
      if (DONE.has(value.state)) {
        if (value.creating && !value.slotReleased) {
          await store.update(keyFor('capacity', process.env.NORA_ZOOM_HOST || 'default'), r => r && ({ ...r, slots: r.slots.filter(s => s.key !== key) }));
          await change(key, cur => ({ ...cur, slotReleased: true }));
        }
        if (permitted(value.origin)) await notify(key);
        continue;
      }
      if (permitted(value.origin)) await notify(key);
      if (!authorized(value.origin) && !value.bot) continue;
      if (value.ending && value.retryLeave && value.retryLeave <= now()) {
        await leave(value.bot).catch(() => {});
        await change(key, cur => ({ ...cur, retryLeave: now() + 60000 }));
      }
      if (['requested','room_created'].includes(value.state) && (value.retryAfter || 0) <= now()) await advance(key);
      else if (observe && value.bot && (!value.scheduledAt || Date.parse(value.scheduledAt) < now() + 60000)) {
        const observed = await observe(value.bot).catch(() => null);
        if (observed && (observed.code !== value.providerCode || Date.parse(observed.at) > value.providerAt)) {
          await status(value.bot, observed.code, observed.at);
        }
      }
    }
    await store.expire(now());
  }
  return { request, advance, status, control, tick, roomKey, cancelCalendar,
    forBot: async bot => { const link = await store.read(keyFor('bot', bot)); return link && store.read(link.key); } };
}
module.exports = { meetingService };
