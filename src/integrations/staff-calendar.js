'use strict';

const axios = require('axios');
const { createGoogleCalendarTools, guestsMatch } = require('./google-calendar-tools');

const endpoint = 'https://www.googleapis.com/calendar/v3/calendars/primary/events/';
const displayTime = value => new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago',
  month:'short', day:'numeric', year:'numeric', hour:'numeric', minute:'2-digit', timeZoneName:'short' }).format(new Date(value));
const datePair = ({ start, end }) => [start, end].every(v => typeof v === 'string' &&
  /T.+(?:Z|[+-]\d\d:\d\d)$/i.test(v) && Number.isFinite(Date.parse(v))) && Date.parse(end) > Date.parse(start);
const safeText = s => String(s).replace(/[<>&]/g, c => ({'<':'&lt;', '>':'&gt;', '&':'&amp;'})[c]);

function staffCalendar({ token, interactionRef, accountHash, http = axios }) {
  const headers = { Authorization: 'Bearer ' + token };
  const get = async id => (await http.request({ method: 'get', url: endpoint + encodeURIComponent(id),
    headers, timeout: 8000, maxRedirects: 0 })).data;
  const native = Object.fromEntries(createGoogleCalendarTools({ getAccessToken: async () => token,
    interactionRef, http }).map(t => [t.definition.name, t]));
  const list = native.calendar_list_events;
  const { calendar_id, ...fields } = list.definition.input_schema.properties;
  const listTool = { definition: { ...list.definition, description: "Read only the requester's own primary calendar. Select a single occurrence for changes.",
    input_schema: { ...list.definition.input_schema, properties: fields } }, execute: async input => {
    const result = await list.execute({ ...input, calendar_id: 'primary' });
    return { next_page_token: result.next_page_token, events: result.events.map(({ id, summary, start, end }) => ({ id, summary, start, end })) };
  } };
  const busy = native.calendar_get_free_busy;
  async function availability(input) {
    const ids = input.attendee_emails || [];
    if (ids.length > 49) throw new Error('Availability supports up to 49 guests.');
    const result = await busy.execute(input);
    // A matching count is not evidence that a particular guest was checked.
    // Google can identify the primary calendar by its verified mailbox.
    const keys = new Set(Object.keys(result.calendars).map(id=>id.toLowerCase()));
    const primary = keys.has('primary') || (accountHash && [...keys].some(id=>require('./requester-calendar-auth').digest(id)===accountHash));
    if (!primary || ids.some(id=>!keys.has(id.toLowerCase())) ||
        Object.values(result.calendars).some(c => c.errors.length || !Array.isArray(c.busy))) throw new Error('Google did not share availability for every requested calendar.');
    return result;
  }
  async function proposal(action, input) {
    let current;
    if (action !== 'book') {
      if (!input.event_id || !/^[\w-]+$/.test(input.event_id)) throw new Error('Choose a single event from the calendar.');
      current = await get(input.event_id);
      if (current.id !== input.event_id || current.status === 'cancelled' || !current.organizer?.self || !current.etag || current.recurrence ||
          current.attendeesOmitted || (current.eventType && current.eventType !== 'default'))
        throw new Error('Choose one active meeting occurrence that you organize.');
    }
    const summary = String(current?.summary || input.summary || '').trim();
    if (!summary || summary.length > 500) throw new Error('A meeting title is required.');
    let guests = current ? (current.attendees || []).filter(a => !a.self && !a.organizer).map(a => a.email) : input.attendee_emails || [];
    if (!Array.isArray(guests) || guests.length > 49 || guests.some(s => typeof s !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s))) throw new Error('Verify the guest email addresses.');
    guests = [...new Set(guests.map(s => s.toLowerCase()))];
    if (action !== 'cancel' && !datePair(input)) throw new Error('Provide the start and end with time zone offsets.');
    const oldStart = current?.start?.dateTime || current?.start?.date;
    const description = [action === 'book' ? 'Book' : action === 'move' ? 'Move' : 'Cancel', '“' + safeText(summary) + '”',
      oldStart && 'scheduled for ' + (current.start.dateTime ? displayTime(oldStart) : oldStart),
      action !== 'cancel' && (action === 'move' ? 'to ' : 'for ') + displayTime(input.start) + ' through ' + displayTime(input.end),
      guests.length > 0 && 'with ' + guests.map(safeText).join(', '),
      action === 'book' && input.add_google_meet === true && '(Google Meet requested)'].filter(Boolean).join(' ');
    return { action, interactionRef, summary, guests, eventId: current?.id, etag: current?.etag,
      start: input.start, end: input.end, addMeet: input.add_google_meet === true, description };
  }
  async function requireFree(start, end, guests) {
    const current = await availability({ time_min: start, time_max: end, attendee_emails: guests });
    if (Object.values(current.calendars).some(c => c.busy.length)) throw new Error('The selected time is now busy.');
  }
  async function commit(p) {
    if (p.action === 'book') {
      await requireFree(p.start, p.end, p.guests);
      const result = await native.calendar_create_event.execute({ summary: p.summary, attendee_emails: p.guests,
        start: p.start, end: p.end, add_google_meet: p.addMeet });
      if (!result.verified) throw new Error('Google did not verify the booking.');
      return result.event;
    }
    const original = await get(p.eventId);
    if (original.id !== p.eventId || original.status === 'cancelled' || !original.organizer?.self || original.recurrence ||
        original.etag !== p.etag || !guestsMatch(original, p.guests))
      throw new Error('The meeting changed. Ask again to use the current version.');
    const cancel = p.action === 'cancel';
    if (!cancel) {
      // Google free/busy includes the meeting being moved. Recheck newly occupied time
      // immediately before writing, including any extension on either side of the original.
      const start = Date.parse(p.start), end = Date.parse(p.end);
      const oldStart = Date.parse(original.start?.dateTime), oldEnd = Date.parse(original.end?.dateTime);
      if (!(oldStart < oldEnd) || start >= oldEnd || end <= oldStart || original.transparency === 'transparent') {
        await requireFree(p.start, p.end, p.guests);
      } else {
        if (start < oldStart) await requireFree(p.start, original.start.dateTime, p.guests);
        if (end > oldEnd) await requireFree(original.end.dateTime, p.end, p.guests);
      }
    }
    await http.request({ method: cancel ? 'delete' : 'patch', url: endpoint + encodeURIComponent(p.eventId),
      headers: { ...headers, 'If-Match': p.etag }, params: { sendUpdates: 'all' }, timeout: 8000, maxRedirects: 0,
      ...(!cancel && { data: { start: { dateTime: p.start }, end: { dateTime: p.end } } }) });
    let result;
    try { result = await get(p.eventId); }
    catch (err) { if (cancel && [404, 410].includes(err.response?.status)) return {}; throw err; }
    if (result.id !== p.eventId || (cancel ? result.status !== 'cancelled' : result.status === 'cancelled' ||
      !guestsMatch(result, p.guests) || Date.parse(result.start?.dateTime) !== Date.parse(p.start) || Date.parse(result.end?.dateTime) !== Date.parse(p.end)))
      throw new Error('Google did not verify the change.');
    return { html_link: result.htmlLink };
  }
  return { listTool, busyTool: { definition: { ...busy.definition, description: "Read the requester's and guests' busy times. Supply verified guest emails." }, execute: availability }, proposal, commit };
}
module.exports = { staffCalendar };
