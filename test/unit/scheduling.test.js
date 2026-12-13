'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nora-unit-'));
process.env.NORA_DATA_DIR = dataDir;
process.env.NORA_TEST_MODE = '1';
delete process.env.DATABASE_URL;
delete process.env.DATABASE_PUBLIC_URL;

const { __test: helpers } = require('../../server');
const { SCHEDULE_TZ } = require('../../src/lib/scheduling');

test.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

test('task extraction timezone is exported and valid for date formatting', () => {
  assert.equal(SCHEDULE_TZ, 'America/Chicago');
  assert.doesNotThrow(() => new Intl.DateTimeFormat('en-US', { timeZone: SCHEDULE_TZ }).format(new Date()));
});

test('daily recurrence selects the next Central-time occurrence', () => {
  assert.equal(
    helpers.computeNextRun('daily:10:30', new Date('2026-01-15T15:00:00.000Z')),
    '2026-01-15T16:30:00.000Z'
  );
  assert.equal(
    helpers.computeNextRun('daily:08:00', new Date('2026-01-15T15:00:00.000Z')),
    '2026-01-16T14:00:00.000Z'
  );
});

test('weekday recurrence skips weekends', () => {
  assert.equal(
    helpers.computeNextRun('weekdays:09:00', new Date('2026-01-16T23:00:00.000Z')),
    '2026-01-19T15:00:00.000Z'
  );
});

test('weekly recurrence selects the requested weekday', () => {
  assert.equal(
    helpers.computeNextRun('weekly:friday:16:00', new Date('2026-01-15T15:00:00.000Z')),
    '2026-01-16T22:00:00.000Z'
  );
});

test('monthly recurrence clamps oversized days to month end', () => {
  assert.equal(
    helpers.computeNextRun('monthly:31:09:00', new Date('2026-02-01T15:00:00.000Z')),
    '2026-02-28T15:00:00.000Z'
  );
});

test('multi-week recurrence supports a true biweekly cadence in Central time', () => {
  assert.equal(
    helpers.computeNextRun('every:2:weeks:09:00', new Date('2026-07-21T18:30:00.000Z')),
    '2026-08-04T14:00:00.000Z'
  );
  assert.equal(helpers.isValidRecurrence('every:2:weeks:09:00'), true);
  assert.equal(helpers.isValidRecurrence('every:0:weeks:09:00'), false);
  assert.equal(helpers.isValidRecurrence('every:2:days:09:00'), false);
});

test('recurrence remains on the requested wall time across DST', () => {
  assert.equal(
    helpers.computeNextRun('daily:09:00', new Date('2026-03-08T12:00:00.000Z')),
    '2026-03-08T14:00:00.000Z'
  );
});

test('invalid recurrence rules are rejected', () => {
  assert.equal(helpers.computeNextRun('sometimes:09:00'), null);
  assert.equal(helpers.computeNextRun('weekly:noday:09:00'), null);
  assert.equal(helpers.computeNextRun('monthly:0:09:00'), null);
  assert.equal(helpers.isValidRecurrence('weekly:friday:16:00'), true);
  assert.equal(helpers.isValidRecurrence('weekly:noday:16:00'), false);
  assert.equal(helpers.isValidRecurrence(''), true);
});

test('task eligibility respects status and scheduled time', () => {
  const now = new Date('2026-01-15T15:00:00.000Z');
  assert.equal(helpers.isTaskEligibleNow({ status: 'pending', scheduled_for: null }, now), true);
  assert.equal(helpers.isTaskEligibleNow({ status: 'done', scheduled_for: null }, now), false);
  assert.equal(helpers.isTaskEligibleNow({ status: 'pending', scheduled_for: '2026-01-15T14:59:00.000Z' }, now), true);
  assert.equal(helpers.isTaskEligibleNow({ status: 'pending', scheduled_for: '2026-01-15T15:01:00.000Z' }, now), false);
});


test('localized dates use the right DST offset including skipped and repeated minutes', () => {
  const {tzDateToUtc} = require('../../src/lib/scheduling');
  const at = (month, day, hour, zone = 'America/Chicago') =>
    tzDateToUtc(2027, month, day, hour, 15, zone).toISOString();
  // Missing wall minutes advance by the gap. Repeated minutes use the first occurrence.
  assert.equal(at(3, 14, 2), '2027-03-14T08:15:00.000Z');
  assert.equal(at(3, 14, 3), '2027-03-14T08:15:00.000Z');
  assert.equal(at(3, 14, 9, 'America/Los_Angeles'), '2027-03-14T16:15:00.000Z');
  assert.equal(at(11, 7, 1), '2027-11-07T06:15:00.000Z');
  assert.equal(at(11, 7, 2), '2027-11-07T08:15:00.000Z');
  assert.equal(at(4, 4, 2, 'Australia/Sydney'), '2027-04-03T15:15:00.000Z');
  assert.equal(at(10, 3, 2, 'Australia/Sydney'), '2027-10-02T16:15:00.000Z');
});

test('daily and weekly recurrences count local dates instead of elapsed hours around a clock change', () => {
  const next = (rule, from) => helpers.computeNextRun(rule, new Date(from));
  const spring = '2027-03-14T05:45:00Z'; // Saturday 11:45 PM Central
  const fall = '2027-11-07T05:45:00Z'; // Sunday 12:45 AM Central
  assert.equal(next('daily:9:00', spring), next('daily:09:00', spring));
  assert.equal(next('daily:09:00', spring), '2027-03-14T14:00:00.000Z');
  assert.equal(next('daily:00:15', fall), '2027-11-08T06:15:00.000Z');
  assert.equal(next('weekly:sunday:09:00', spring), '2027-03-14T14:00:00.000Z');
  assert.equal(next('weekly:monday:09:00', fall), '2027-11-08T15:00:00.000Z');
  assert.equal(next('every:2:weeks:09:00', spring), '2027-03-27T14:00:00.000Z');
  assert.equal(next('every:2:weeks:09:00', fall), '2027-11-21T15:00:00.000Z');
});

test('malformed recurrences are rejected and never eligible even if already stored', () => {
  for (const rule of ['daily:-25:00','weekdays:23:70','daily:09:00:ignored','weekly:constructor:09:00',
    'daily:09:','daily:9.5:00','daily:Infinity:00','weekly:sunday:24:00','monthly:2.5:09:00',
    'monthly:00:09:00','every:2:weeks:09:00:x','every:53:weeks:09:00',{},true]) {
    assert.equal(helpers.computeNextRun(rule),null,String(rule));
    assert.equal(helpers.isValidRecurrence(rule),false,String(rule));
    assert.equal(helpers.isTaskEligibleNow({status:'pending',recurrence:rule}),false,String(rule));
  }
});
