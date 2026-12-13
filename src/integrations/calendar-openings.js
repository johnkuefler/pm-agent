'use strict';

const MINUTE = 60000;

function calendarOpenings(result, { duration_minutes = 30, time_zone = 'America/Chicago',
  include_outside_business_hours = false, include_weekends = false }, now = Date.now(), ranking) {
  const duration = Number(duration_minutes);
  const from = Date.parse(result.time_min), until = Date.parse(result.time_max);
  if (!Number.isInteger(duration) || duration < 1 || duration > 1440 ||
      !Number.isFinite(from) || !Number.isFinite(until) || until <= from || until - from > 32 * 86400000)
    throw new Error('Check at most 31 days and specify a meeting length in minutes.');
  const calendars = Object.values(result.calendars);
  if (!calendars.length || calendars.some(c => c.errors.length || !Array.isArray(c.busy))) throw new Error('Availability is incomplete.');
  const busy = calendars.flatMap(c => c.busy.map(b => [Date.parse(b.start), Date.parse(b.end)]));
  if (busy.some(([s,e]) => !Number.isFinite(s) || !Number.isFinite(e) || e < s)) throw new Error('Invalid Google busy interval.');
  const clock = new Intl.DateTimeFormat('en-US', { timeZone:time_zone, hourCycle:'h23', hour:'numeric', weekday:'short' });
  const format = new Intl.DateTimeFormat('en-US', { timeZone:time_zone, weekday:'short', month:'short', day:'numeric',
    hour:'numeric', minute:'2-digit', timeZoneName:'short' });
  const workTime = t => {
    const parts = Object.fromEntries(clock.formatToParts(t).map(p => [p.type,p.value]));
    return (include_weekends || !['Sat','Sun'].includes(parts.weekday)) && Number(parts.hour) >= 9 && Number(parts.hour) < 17;
  };
  const slots = [];
  const step = 5 * MINUTE;
  // Free/busy intervals use an inclusive start and exclusive end. Compare absolute
  // instants before formatting a candidate in the requester's chosen time zone.
  for (let s = Math.max(from, Math.ceil(now / step) * step); s + duration * MINUTE <= until && slots.length < (ranking ? 256 : 3); s += step) {
    const e = s + duration * MINUTE;
    if (!include_outside_business_hours && (duration > 480 || !workTime(s) || !workTime(e - 1))) continue;
    if (busy.some(([a,b]) => a < e && b > s)) continue;
    slots.push({ start:new Date(s).toISOString(), end:new Date(e).toISOString(), label:format.format(s) });
    s += (Math.ceil(duration / 5) - 1) * step;
  }
  return { duration, slots:ranking ? require('../runtime/brain/social/openings').recommend({...ranking,slots,busy,zone:time_zone}) : slots };
}
// Carry the verified calendars and duration across date corrections, even
// when there were no openings. This never prepares or approves a write.
function revisedWindow(text, search, now = new Date()) {
  if (!search) return null;
  const match = /^(?:(?:no|actually|sorry|instead|i meant|what about|how about|try|make (?:that|it))[, ]+)*(today|tomorrow|monday|tuesday|wednesday|thursday|friday|saturday|sunday)(?: (morning|afternoon))?(?: instead)?[?!. ]*$/i.exec(text);
  if (!match) return null;
  const {getDatePartsInTz, tzDateToUtc, SCHEDULE_TZ} = require('../lib/scheduling');
  const zone = search.time_zone || SCHEDULE_TZ;
  const {year,month,day} = getDatePartsInTz(now, zone);
  const weekday = match[1].toLowerCase();
  const days = ['sunday','monday','tuesday','wednesday','thursday','friday','saturday'];
  const currentDay = new Date(Date.UTC(year,month-1,day)).getUTCDay();
  const offset = weekday === 'today' ? 0 : weekday === 'tomorrow' ? 1 : (days.indexOf(weekday)-currentDay+7)%7;
  const at = (hour,minute=0) => tzDateToUtc(year,month,day+offset,hour,minute,zone).toISOString();
  const priorStart = getDatePartsInTz(new Date(search.time_min), zone);
  const priorEnd = getDatePartsInTz(new Date(search.time_max), zone);
  const period = match[2]?.toLowerCase();
  if (!period && (priorStart.day !== priorEnd.day || priorStart.month !== priorEnd.month)) return null;
  const targetDay=(currentDay+offset)%7;
  // Include a requested weekend day without widening normal hours to midnight.
  const {include_weekends, ...window} = search;
  return {...window, ...([0,6].includes(targetDay) && {include_weekends:true}), time_min:period ? at(period === 'morning' ? 9 : 12) : at(priorStart.hour,priorStart.minute),
    time_max:period ? at(period === 'morning' ? 12 : 17) : at(priorEnd.hour,priorEnd.minute)};
}

module.exports = { calendarOpenings, revisedWindow };
