'use strict';

// Scheduling helpers
// ------------------
// Recurrence rules use a small keyword DSL (all times America/Chicago):
//   daily:HH:MM             — every day at HH:MM
//   weekdays:HH:MM          — Mon-Fri at HH:MM
//   weekly:dayname:HH:MM    — e.g., weekly:friday:16:00 (sunday..saturday)
//   monthly:N:HH:MM         — Nth day of month at HH:MM (1-31; clamped to last day)
//   every:N:weeks:HH:MM     — every N weeks from the most recent completion/seed
const SCHEDULE_TZ = 'America/Chicago';
const WEEKDAY_INDEX = { sunday: 0, monday: 1, tuesday: 2, wednesday: 3, thursday: 4, friday: 5, saturday: 6 };

function getTzOffsetMinutes(date, tz) {
  // Returns the offset in minutes for the given instant in the given tz.
  // Example: during CDT, returns -300 (UTC-5 means tz time is 300min behind UTC).
  const dtf = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit'
  });
  const parts = Object.fromEntries(dtf.formatToParts(date).map(p => [p.type, p.value]));
  const asIfUtc = Date.UTC(
    Number(parts.year), Number(parts.month) - 1, Number(parts.day),
    Number(parts.hour), Number(parts.minute), Number(parts.second)
  );
  return Math.round((asIfUtc - date.getTime()) / 60000);
}

function getDatePartsInTz(date, tz) {
  const dtf = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hour12: false, weekday: 'long',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit'
  });
  const parts = Object.fromEntries(dtf.formatToParts(date).map(p => [p.type, p.value]));
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour) % 24,
    minute: Number(parts.minute),
    weekday: parts.weekday.toLowerCase()
  };
}

function agencyCalendar(date = new Date()) {
  const { year, month, day } = getDatePartsInTz(date, SCHEDULE_TZ);
  const midnight = new Date(Date.UTC(year, month - 1, day));
  const monday = midnight.getTime() - (midnight.getUTCDay() + 6) % 7 * 86400000;
  const iso = time => new Date(time).toISOString().slice(0, 10);
  return { today: iso(midnight), monday: iso(monday), sunday: iso(monday + 6 * 86400000) };
}

function agencyDateLabel(date = new Date()) {
  return new Intl.DateTimeFormat('en-US', { timeZone: SCHEDULE_TZ, dateStyle: 'full' }).format(date) + ' in Central time.';
}

function tzDateToUtc(year, month, day, hour, minute, tz) {
  // Use the earlier offset when a clock repeats. If an offset changes before
  // the target minute, recheck the result. A skipped minute moves forward
  // by the gap, preserving the requested minutes past the hour.
  const wall = Date.UTC(year, month - 1, day, hour, minute);
  const before = getTzOffsetMinutes(new Date(wall - 86400000), tz);
  const first = new Date(wall - before * 60000);
  const actual = getTzOffsetMinutes(first, tz);
  if (actual === before) return first;
  const adjusted = new Date(wall - actual * 60000);
  return getTzOffsetMinutes(adjusted, tz) === actual ? adjusted : first;
}

function daysInMonth(year, month /* 1-12 */) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function parseRecurrence(rule) {
  if (typeof rule !== 'string') return null;
  const match = /^(daily|weekdays|weekly:[a-z]+|monthly:\d{1,2}|every:\d{1,2}:weeks):([01]?\d|2[0-3]):([0-5]\d)$/.exec(rule.trim().toLowerCase());
  if (!match) return null;
  const [kind, arg] = match[1].split(':');
  if (kind === 'weekly' && !Object.hasOwn(WEEKDAY_INDEX, arg)) return null;
  if (kind === 'monthly' && !(+arg >= 1 && +arg <= 31)) return null;
  if (kind === 'every' && !(+arg >= 1 && +arg <= 52)) return null;
  return { kind, arg, hh: Number(match[2]), mm: Number(match[3]) };
}

function computeNextRun(rule, fromTime = new Date()) {
  const parsed = parseRecurrence(rule);
  if (!parsed || !(fromTime instanceof Date) || !Number.isFinite(+fromTime)) return null;
  const { kind, arg, hh, mm } = parsed;
  const tz = SCHEDULE_TZ;
  const now = getDatePartsInTz(fromTime, tz);

  // Advance local calendar dates. A local day can span 23 or 25 hours.
  const onDay = offset => tzDateToUtc(now.year, now.month, now.day + offset, hh, mm, tz);

  if (kind === 'daily') {
    let candidate = onDay(0);
    if (candidate <= fromTime) candidate = onDay(1);
    return candidate.toISOString();
  }

  if (kind === 'weekdays') {
    for (let i = 0; i < 8; i++) {
      const wIdx = (WEEKDAY_INDEX[now.weekday] + i) % 7;
      if (wIdx >= 1 && wIdx <= 5) {
        const candidate = onDay(i);
        if (candidate > fromTime) return candidate.toISOString();
      }
    }
    return null;
  }

  if (kind === 'weekly') {
    const target = WEEKDAY_INDEX[arg];
    const todayIdx = WEEKDAY_INDEX[now.weekday];
    const daysAhead = (target - todayIdx + 7) % 7;
    let candidate = onDay(daysAhead);
    if (candidate <= fromTime) candidate = onDay(daysAhead + 7);
    return candidate.toISOString();
  }

  if (kind === 'monthly') {
    const dom = Number(arg);
    const onMonth = (year, month) =>
      tzDateToUtc(year, month, Math.min(dom, daysInMonth(year, month)), hh, mm, tz);
    let candidate = onMonth(now.year, now.month);
    if (candidate.getTime() <= fromTime.getTime()) {
      const nextMonth = now.month === 12 ? 1 : now.month + 1;
      const nextYear = now.month === 12 ? now.year + 1 : now.year;
      candidate = onMonth(nextYear, nextMonth);
    }
    return candidate.toISOString();
  }

  if (kind === 'every') return onDay(Number(arg) * 7).toISOString();

  return null;
}

function isValidRecurrence(rule) {
  return rule == null || rule === '' || parseRecurrence(rule) !== null;
}

function isTaskEligibleNow(task, now = new Date()) {
  if (task.status !== 'pending' || !isValidRecurrence(task.recurrence)) return false;
  if (!task.scheduled_for) return true;
  return new Date(task.scheduled_for).getTime() <= now.getTime();
}

module.exports = {
  SCHEDULE_TZ,
  tzDateToUtc,
  agencyCalendar,
  agencyDateLabel,
  computeNextRun,
  isValidRecurrence,
  isTaskEligibleNow,
  getDatePartsInTz,
};
