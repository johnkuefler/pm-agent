'use strict';

const { randomUUID } = require('node:crypto');
const { keyFor } = require('../../runtime/collaboration-store');
const { zoomLink } = require('../../integrations/zoom-meetings');

function desktopRoom(value) {
  const parsed = zoomLink(value);
  return Boolean(parsed && /^\d{9,11}$/.test(process.env.NORA_DESKTOP_TEST_ROOM || '')
    && parsed.id === process.env.NORA_DESKTOP_TEST_ROOM);
}
function registerDesktop(app, { requireAuth, requireOperatorAuth, store, policy, scope, issueToken, registerToken,
  persist, revoke, host, onMute }) {
  app.post('/admin/collaboration/desktop', requireAuth, requireOperatorAuth, async (req, res) => {
    const cfg = policy();
    const origin = cfg?.desktopOrigin && { ...cfg.desktopOrigin, team: cfg.workspace };
    const room = zoomLink(req.body?.meeting_url);
    if (!process.env.DASHBOARD_PASSWORD || process.env.NORA_ZOOM_ENABLED !== '1' ||
      !origin || !scope(origin)?.actions.includes('meet') || !room || !desktopRoom(room.url)) {
      return res.status(403).json({ error: 'Configure the dedicated test room and authorized desktop origin first.' });
    }
    const key = keyFor('desktop', [room.id]);
    const token = issueToken();
    if (!token) return res.status(409).json({ error: 'Meeting voice is disabled.' });
    const bot = 'desktop-' + randomUUID();
    const result = await store.update(key, old => old && old.expires > Date.now() && old.state !== 'ended' ? null : {
      bot, origin, room, mode: 'conversation', muted: false, state: 'bot_requested', expires: Date.now() + 2 * 3600000 });
    if (!result.changed) return res.status(409).json({ error: 'A desktop session is active. End it before replacing it.' });
    registerToken(token, bot, key);
    await persist();
    res.set('Cache-Control', 'no-store').json({ bot_id: bot, status: 'desktop_prepared', token_expires_at: result.value.expires,
      media_url: 'https://' + host() + '/voice-agent#token=' + encodeURIComponent(token) });
  });
  app.post('/admin/collaboration/desktop/control', requireAuth, requireOperatorAuth, async (req, res) => {
    if (!process.env.DASHBOARD_PASSWORD) return res.sendStatus(403);
    const key = keyFor('desktop', [process.env.NORA_DESKTOP_TEST_ROOM]);
    const { action, bot_id: bot } = req.body || {};
    if (!['in_call','end','mute','unmute'].includes(action)) return res.sendStatus(400);
    const result = await store.update(key, m => {
      if (!m || m.bot !== bot || m.state === 'ended' || m.expires <= Date.now()) return null;
      if (action === 'end') return { ...m, state: 'ended', muted: true };
      if (action === 'in_call') return { ...m, state: 'in_call' };
      return { ...m, muted: action === 'mute', explicitMute: true, quietUntil: null };
    });
    if (!result.changed) return res.sendStatus(409);
    if (action !== 'in_call') await onMute(bot, result.value.muted);
    if (action === 'end') { revoke(bot); await persist(); }
    res.json({ state: result.value.state, muted: result.value.muted });
  });
}
module.exports = { desktopRoom, registerDesktop };
