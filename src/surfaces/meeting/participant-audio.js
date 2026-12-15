'use strict';

// Signed Recall events identify the speaker independently of the mixed microphone. A participant
// name or claimed email cannot enable the microphone path for a pilot Zoom account.
const { EVENTS } = require('./speaker-labels');
function applyParticipantEvent(session, body, policy, signed = false) {
  if (!EVENTS.includes(body.event)) return;
  const event = body.data?.data;
  const person = event?.participant;
  if (person?.id == null) return;
  const id = String(person.id);
  const timestamp = Date.parse(event.timestamp?.absolute);
  if (!Number.isFinite(timestamp)) return;
  const roster = session.voiceRoster ||= new Map();
  const previous = roster.get(id);
  if (previous && timestamp < previous.timestamp) return;
  const action = body.event.slice('participant_events.'.length);
  const zoom = person.extra_data?.zoom;
  const stableId = zoom?.guest === true ? null : zoom && Object.hasOwn(zoom, 'conf_user_id') ? zoom.conf_user_id :
    action === 'join' ? null : previous?.stableId;
  if (action !== 'join' && !previous) roster.uncertain = true;
  const human = typeof stableId === 'string' && policy?.humanZoomAccounts?.includes(stableId) === true;
  const present = action !== 'leave';
  const speaking = present && (action === 'speech_on' || (action !== 'speech_off' && previous?.speaking === true));
  const recording = body.data?.recording?.id;
  const joinedAt = signed && action==='join' && zoom?.guest===false && stableId ? timestamp :
    signed && action!=='join' && previous?.present && previous.stableId===stableId && previous.recording===recording ? previous.joinedAt : null;
  // A signed admission can bind an explicit, occurrence-only audience grant.
  // It never identifies a guest as staff, even if their display name matches.
  const admittedAt=signed && action==='join' ? timestamp :
    signed && previous?.present && previous.recording===recording && previous.stableId===stableId ? previous.admittedAt : null;
  roster.set(id, { present, speaking, human, timestamp, stableId, joinedAt, recording, admittedAt });
  if (present && human && !previous?.human) session.greetHuman?.();
  if ((present && !human && !previous?.present) || (previous?.present && stableId !== previous.stableId)) session.resetVoiceAudience?.();
  else session.revalidateVoiceAudience?.();
}
function humanSpeaking(session) {
  const active = [...(session.voiceRoster?.values() || [])].filter(p => p.present && p.speaking);
  return active.length > 0 && active.every(p => p.human);
}
// A staff DM invitation can use participant-filtered audio. Accelerate
// only a known solo caller. This does not grant any access to records.
function singleCaller(meeting, roster) {
  if (!meeting.origin.direct || meeting.origin.calendar || meeting.mode !== 'conversation' ||
      !roster?.fromAdmission || roster.uncertain) return false;
  const present = [...roster.values()].filter(p=>p.present);
  return present.length === 1 && present[0].human === true;
}
module.exports = { EVENTS, applyParticipantEvent, humanSpeaking, singleCaller };
