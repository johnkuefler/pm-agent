'use strict';

// Signed Recall events identify the speaker independently of the mixed microphone. A participant
// name or claimed email cannot enable the microphone path for a pilot Zoom account.
const EVENTS = ['join', 'leave', 'update', 'speech_on', 'speech_off'].map(s => 'participant_events.' + s);
function applyParticipantEvent(session, body, policy) {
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
  const stableId = person.extra_data?.zoom?.conf_user_id || previous?.stableId;
  const human = typeof stableId === 'string' && policy?.humanZoomAccounts?.includes(stableId) === true;
  const present = action !== 'leave';
  const speaking = present && (action === 'speech_on' || (action !== 'speech_off' && previous?.speaking === true));
  roster.set(id, { present, speaking, human, timestamp, stableId });
  if (present && human && !previous?.human) session.greetHuman?.();
  if (present && !human && !previous?.present) session.resetVoiceAudience?.();
}
function humanSpeaking(session) {
  const active = [...(session.voiceRoster?.values() || [])].filter(p => p.present && p.speaking);
  return active.length > 0 && active.every(p => p.human);
}
module.exports = { EVENTS, applyParticipantEvent, humanSpeaking };
