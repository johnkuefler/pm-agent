'use strict';
const { EVENTS, trackSpeaker } = require('./speaker-labels');
const { observeAudience } = require('./live-discussion');

// Mute and unmute require an explicit control from a participant.
function parseNoraMuteCommand(text) {
  const normalized = String(text || '').trim().toLowerCase().replace(/[.!]+$/, '').trim();
  const match = normalized.match(/^(?:@?nora[\s,:-]+(unmute|mute)|(unmute|mute)[\s,:-]+@?nora)$/);
  return match ? (match[1] || match[2]) : null;
}

function registerMeetingChatControls(app, { sessions, newSession, verifyRecallRealtime,
  axios, RECALL_BASE, RECALL_CONTROL_TIMEOUT_MS, collaboration, persistMute, screens }) {
function setMeetingMuted(botId, muted) {
  if (!botId) return null;
  const session = sessions[botId] || (sessions[botId] = newSession());
  if (muted && !session.muted) session.resetMeetingAppraisal?.();
  session.muted = Boolean(muted);
  if(muted)session.sharedWindow?.stop();
  if (session.voiceClientWs?.readyState === 1) {
    try {
      session.voiceClientWs.send(JSON.stringify({ type: 'nora.mute', muted: session.muted }));
    } catch (error) {
      // The browser may disconnect between the ready-state check and send. The session flag is
      // authoritative and will be replayed if the avatar reconnects.
      console.warn(`Meeting mute signal failed for ${botId}:`, error.message);
    }
  }
  return session;
}

app.post('/webhook/chat-control', verifyRecallRealtime, async (req, res) => {
  res.sendStatus(200);
  const eventType = req.body?.event;
  if (eventType !== 'participant_events.chat_message') {
    const bot = req.body?.data?.bot?.id;
    if (bot && EVENTS.includes(eventType)) {
      const session = sessions[bot] || (sessions[bot] = newSession());
      if(req.recallVerified && (eventType==='participant_events.join'||eventType==='participant_events.leave')){
        session.sharedWindow?.stop();
      }
      observeAudience(session, req.body);
      trackSpeaker(session, req.body);
    }
    if (bot && sessions[bot] && (req.recallVerified || process.env.NORA_COLLAB_POLICY || process.env.NORA_AGENCY_BRIEFS === '1')) {
      require('./participant-audio').applyParticipantEvent(sessions[bot], req.body, require('../../runtime/access-context').policy(), req.recallVerified);
    }
    return;
  }
  const eventData = req.body?.data?.data;
  const text = eventData?.data?.text || req.body?.data?.chat_message?.text || '';
  if(req.recallVerified && screens && await screens.command(req.body).catch(()=>true))return;
  if (req.recallVerified && /^nora[,\s]+confirm task\b/i.test(text.trim())) {
    await collaboration.spokenTasks.chat(req.body);
    return;
  }
  if (req.recallVerified && process.env.NORA_AGENCY_BRIEFS === '1' && /^nora[, ]+link my slack[.!]?$/i.test(text.trim())) {
    await collaboration.access.issueZoom(req.body?.data?.bot?.id,eventData.participant).catch(()=>{});
    return;
  }
  const command = parseNoraMuteCommand(text);
  if (!command) return;
  const botId = req.body?.data?.bot?.id;
  if (!botId) return;

  const muted = command === 'mute';
  const mapping = collaboration && (process.env.NORA_COLLAB_POLICY || process.env.NORA_MEETING_DM_ACTORS)
    ? await collaboration.store.read(require('../../runtime/collaboration-store').keyFor('bot', botId)) : null;
  if (mapping) {
    const account = eventData?.participant?.extra_data?.zoom?.conf_user_id;
    const humans = require('../../runtime/access-context').policy()?.humanZoomAccounts;
    if (command === 'unmute' && (!account || !humans?.includes(account))) {
      const meeting = await collaboration.store.read(mapping.key);
      if (!meeting?.origin.meetingOnly) return;
    }
    await collaboration.meetings.control(mapping.key, command);
  }
  else { setMeetingMuted(botId, muted); await persistMute?.(botId, muted); }
  const speaker = eventData?.participant?.name || 'participant';
  console.log(`Meeting voice ${muted ? 'muted' : 'unmuted'} by ${speaker} for bot ${botId}`);
  const message = muted
    ? 'Muted. Type “Nora unmute” when you want me to speak again.'
    : 'Voice on. You can talk with me.';
  try {
    await axios.post(`${RECALL_BASE}/bot/${botId}/send_chat_message/`, { message }, {
      headers: { Authorization: `Token ${process.env.RECALL_API_KEY}` },
      timeout: RECALL_CONTROL_TIMEOUT_MS,
    });
  } catch (error) {
    console.warn(`Meeting mute confirmation failed for ${botId}:`, error.message);
  }
});
}

module.exports = { registerMeetingChatControls, parseNoraMuteCommand };
