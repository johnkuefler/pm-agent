'use strict';

const { closeVoiceWindow } = require('../surfaces/meeting/recall-events');

function recallAdapter({ http, base, start, issueToken, registerToken, persistTokens, store, sessions }) {
  const config = () => ({ headers: { Authorization: 'Token ' + process.env.RECALL_API_KEY }, timeout: 6000, maxRedirects: 0 });
  async function join(meeting, key) {
    const updated = await store().update(key, cur => cur.voiceToken ? null : { ...cur, voiceToken: issueToken() });
    const token = updated.value.voiceToken;
    if (!token) throw new Error('Meeting voice is disabled.');
    const result = await start({ meeting_url: meeting.room.url, source: meeting.origin.calendar ? 'calendar' : 'slack',
      meetingKey: key, token, joinAt: meeting.scheduledAt, direct: meeting.origin.meetingOnly && meeting.mode === 'conversation' });
    return result.bot_id;
  }
  async function recoverBot(meeting, key) {
    const { data } = await http.get(base + '/bot/', { ...config(), params: { meeting_url: meeting.room.url, limit: 100 } });
    const matches = (data.results || []).filter(b => b.metadata?.nora_meeting === key);
    if (matches.length !== 1) return null;
    const id = matches[0].id;
    registerToken(meeting.voiceToken, id, key);
    await persistTokens();
    return id;
  }
  const action = (id, path, data) => http.post(base + '/bot/' + encodeURIComponent(id) + '/' + path + '/', data, config());
  function onMute(bot, muted) {
    const session = sessions()[bot];
    if (!session) return;
    if (muted) closeVoiceWindow(session);
    session.muted = muted;
    if (session.voiceStandbyWs?.readyState === 1) {
      if (!muted) session.voiceStandbyWs.close(1000, 'Meeting mode updated');
      return;
    }
    // A fresh provider session cannot emit stale speech or reuse context after an explicit mute.
    if (session.voiceClientWs?.readyState === 1) {
      session.voiceClientWs.send(JSON.stringify({ type: 'nora.mute', muted }));
      session.voiceClientWs.close(1000, 'Meeting mode updated');
    }
  }
  async function observe(bot) {
    const { data } = await http.get(base + '/bot/' + encodeURIComponent(bot) + '/', config());
    const last = data.status_changes?.at(-1);
    return last?.code && last.created_at ? { code: last.code, at: last.created_at } : null;
  }
  return { join, recoverBot, observe, onMute, leave: bot => action(bot, 'leave_call', {}),
    chat: (bot, message) => action(bot, 'send_chat_message', { message }) };
}
module.exports = { recallAdapter };
