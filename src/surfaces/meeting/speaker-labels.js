'use strict';

const EVENTS = ['join', 'leave', 'update', 'speech_on', 'speech_off'].map(s => 'participant_events.' + s);

// Display labels are meeting-local context only. Keep them out of the access roster.
function trackSpeaker(session, body) {
  if (!EVENTS.includes(body.event)) return;
  const event = body.data?.data;
  const person = event?.participant;
  const at = Date.parse(event?.timestamp?.absolute);
  if (person?.id == null || !Number.isFinite(at)) return;
  const id = String(person.id);
  const participants = session.speakerLabels ||= new Map();
  const before = participants.get(id);
  if (before && before.at > at) return;
  const action = body.event.slice('participant_events.'.length);
  const supplied = typeof person.name === 'string' ? person.name.replace(/[\p{C}]/gu,' ').replace(/\s+/g,' ').trim().slice(0,80) : '';
  const name = person.name == null && action !== 'join' ? before?.name : supplied;
  const since = action === 'speech_on' ? at
    : action === 'update' ? before?.since : null;
  participants.set(id, {at, name, since});
}

function activeSpeaker(session, now = Date.now()) {
  if (!session.speakerLabels) return null;
  const active = [...session.speakerLabels.values()].filter(p => p.since != null);
  if (!active.length) return {state:'no active label'};
  if (active.length !== 1) return {state:'overlap'};
  const {name, since} = active[0];
  if (!name || now < since-2000 || now-since > 60000) return {state:'unknown'};
  return {state:'speaking', displayName:name};
}

module.exports = { EVENTS, trackSpeaker, activeSpeaker };
