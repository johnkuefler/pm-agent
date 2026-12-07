'use strict';

const { setTimeout: wait } = require('node:timers/promises');

const days = ['sunday','monday','tuesday','wednesday','thursday','friday','saturday'];
const frequencies = { daily:'Daily', weekdays:'Weekdays', weekly:'Weekly', selectedDays:'Selected days',
  everyXDays:'Every N days', everyXDaysWeekday:'Every N weekdays', every2Weeks:'Every 2 weeks', every3Weeks:'Every 3 weeks',
  every4Weeks:'Every 4 weeks', every5Weeks:'Every 5 weeks', every6Weeks:'Every 6 weeks', monthly:'Monthly',
  every2Months:'Every 2 months', every3Months:'Every 3 months', every4Months:'Every 4 months', every6Months:'Every 6 months', yearly:'Yearly' };
const monthModes = {monthDay:'same calendar date', weekDay:'same weekday of the month', lastDayOfMonth:'last day of the month'};
const schema = {type:'object', additionalProperties:false, required:['frequency'], properties:{
  frequency:{type:'string', enum:Object.keys(frequencies)}, endsAt:{type:'string', description:'Optional last date YYYY-MM-DD'},
  duration:{type:'integer', minimum:1, description:'Required only for everyXDays or everyXDaysWeekday'},
  selectedDays:{type:'array', items:{type:'string',enum:days}, description:'Required only for selectedDays'},
  monthlyRepeatType:{type:'string',enum:Object.keys(monthModes),description:'Monthly schedules default to the due date’s calendar day'}
}};

function normalize(rule) {
  if (!rule || typeof rule !== 'object' || Array.isArray(rule) || !Object.hasOwn(frequencies, rule.frequency)
    || Object.keys(rule).some(k => !Object.hasOwn(schema.properties,k))) throw new Error('Specify a supported repeat schedule.');
  const result = {frequency:rule.frequency};
  if (rule.frequency === 'selectedDays') {
    if (!Array.isArray(rule.selectedDays) || !rule.selectedDays.length || !rule.selectedDays.every(d => days.includes(d)))
      throw new Error('Specify the weekdays for the repeat schedule.');
    result.selectedDays = days.filter(d => rule.selectedDays.includes(d));
  } else if (rule.selectedDays !== undefined) throw new Error('Use selectedDays for specific weekdays.');
  if (['everyXDays','everyXDaysWeekday'].includes(rule.frequency)) {
    if (!Number.isSafeInteger(rule.duration) || rule.duration < 1) throw new Error('Specify the repeat interval in days.');
    result.duration = rule.duration;
  } else if (rule.duration !== undefined) throw new Error('This frequency does not take a day interval.');
  if (/month/i.test(rule.frequency)) {
    result.monthlyRepeatType = rule.monthlyRepeatType ?? 'monthDay';
    if (!Object.hasOwn(monthModes,result.monthlyRepeatType)) throw new Error('Specify a supported monthly pattern.');
  } else if (rule.monthlyRepeatType !== undefined) throw new Error('Only monthly schedules take a monthly pattern.');
  if (rule.endsAt !== undefined) {
    if (typeof rule.endsAt !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(rule.endsAt)
      || !Number.isFinite(Date.parse(rule.endsAt)) || new Date(rule.endsAt).toISOString().slice(0,10) !== rule.endsAt)
      throw new Error('Specify a valid repeat end date.');
    result.endsAt = rule.endsAt;
  }
  return result;
}

function saved(task, included) {
  if (!task || task.parentTaskId || task.parentTask?.id) return undefined;
  if (task.sequenceId === null && task.sequence == null) return false;
  const seq = included?.taskSequences?.[task.sequenceId];
  if (!seq || String(seq.id) !== String(task.sequenceId) || !Object.hasOwn(seq,'endDate')) return undefined;
  const frequency = Object.keys(frequencies).find(f => f.toLowerCase() === seq.frequency?.toLowerCase());
  try {
    return normalize({frequency, ...(seq.endDate && {endsAt:seq.endDate.slice(0,10)}),
      ...(seq.selectedWeekDays?.length && {selectedDays:seq.selectedWeekDays}), ...(seq.duration != null && {duration:seq.duration}),
      ...(seq.monthlyRepeatType && {monthlyRepeatType:seq.monthlyRepeatType})});
  } catch { return undefined; }
}

function label(rule) {
  const cadence = rule.selectedDays ? rule.selectedDays.map(d => d[0].toUpperCase()+d.slice(1)).join(', ')
    : frequencies[rule.frequency].replace(' N ', ' '+rule.duration+' ');
  return cadence + (rule.monthlyRepeatType ? ' ('+monthModes[rule.monthlyRepeatType]+')' : '')
    + (rule.endsAt ? ' through '+rule.endsAt : '');
}

const matches = (a,b) => JSON.stringify(a) === JSON.stringify(b);
const sequencePending = error => error.response?.data?.errors?.some(e => e.detail === 'task sequence not found');

async function readSchedule(get, path, request, expected) {
  // The task and its new sequence can become visible on different reads. Retry reads only.
  let record;
  for (const delay of [0,250,750,1500]) {
    if (delay) await wait(delay, undefined, {signal:request.signal});
    try { record = await get(path+'?include=users,taskSequences', request); }
    catch (error) { if (!sequencePending(error)) throw error; continue; }
    if (expected === undefined || matches(saved(record.task,record.included),expected)) break;
  }
  return record || {};
}

module.exports = { schema, normalize, saved, matches, label, readSchedule, sequencePending };
