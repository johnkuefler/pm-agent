'use strict';

const { audit } = require('../../runtime/source-attestation');
const { meetingIntent } = require('./meeting-commands');

// This incremental rollout grants only a meeting action in a named user's DM.
// All company sources require the separate collaboration policy.
function meetingDmScope(origin) {
  if (!origin?.direct || !/^D[A-Z0-9]+$/.test(origin.channel || '')) return null;
  const identity = origin.team + ':' + origin.user;
  const agency=process.env.NORA_AGENCY_BRIEFS==='1' && process.env.NORA_AGENCY_MEETING_ACTORS?.split(',').includes(identity);
  if (!agency && !process.env.NORA_MEETING_DM_ACTORS?.split(',').includes(identity)) return null;
  return { resources: [], actions: ['meet'], catalog: {}, revision: 'meeting-dm:' + identity };
}

async function meetingDm(body, attestation, command, post, canCreate) {
  const e = body.event;
  if (e?.type !== 'message' || e.channel_type !== 'im' || e.subtype || e.bot_id || e.app_id) return false;
  const origin = { inboundTs:e.ts, team: body.team_id, user: e.user, channel: e.channel, direct: true, meetingOnly: true, thread: e.thread_ts };
  if (!meetingDmScope(origin)) return false;
  const status = /^(?:nora[, ]+)?meeting status[?.!]*$/i.test((e.text || '').trim());
  const intent = meetingIntent(e.text,false,require('./turn').turn(e));
  if (!status && !intent) return false;
  if (!audit(attestation).complete_chain_verified) return true;
  if (status) {
    await post(origin, canCreate() ? 'I can start a Zoom or join one you send me.' :
      'I can join an existing Zoom with my avatar and voice. Send “join this call” followed by the participant link. Creating a new room requires a configured Zoom host.');
  } else await command(origin, e.ts + ':' + e.channel, intent);
  return true;
}
module.exports = { meetingDmScope, meetingDm };
