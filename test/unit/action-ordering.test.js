'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHmac } = require('node:crypto');
const { verifySlackRequest } = require('../../src/runtime/source-attestation');
const { signedActor, slackDrive } = require('../../src/surfaces/slack/drive-pdfs');
const { scopedTasks } = require('../../src/surfaces/slack/scoped-task');
const { createStaffScheduling } = require('../../src/surfaces/slack/staff-calendar');
const appraised = require('../helpers/appraised');

function memory() {
  const rows = new Map();
  return { read: async key => rows.get(key), update: async (key, change) => {
    const prev = rows.get(key), next = change(prev);
    if (next) rows.set(key, { ...next, version: (prev?.version || 0) + 1 });
    return { changed: Boolean(next), value: rows.get(key) };
  } };
}

function signed(ts, text, extra = {}) {
  const event = { type: 'message', user: 'U', channel_type: 'im', channel: 'D', ts, text, ...extra };
  const body = { team_id: 'T', event, event_id: 'Ev' + ts }, rawBody = JSON.stringify(body);
  const timestamp = String(Math.floor(Date.now() / 1000)), signingSecret = 'test';
  const signature = 'v0=' + createHmac('sha256', signingSecret).update('v0:' + timestamp + ':' + rawBody).digest('hex');
  return { event, source: verifySlackRequest({ body, rawBody, signingSecret, timestamp, signature }).attestation };
}

test('a signed reply cannot be moved out of its thread to confirm another request', () => {
  const { event, source } = signed('15.00', 'yes', { thread_ts: '10.00' });
  assert.equal(signedActor(event, source), 'T/U');
  assert.equal(signedActor({ ...event, thread_ts: undefined }, source), null);
});

const pdf = { id: 'F1', mimetype: 'application/pdf', slack_file_id: 'F1' };
const folder = 'https://drive.google.com/drive/folders/';

test('a delayed folder link cannot redirect a newer PDF or supersede a newer destination', async () => {
  const destinations = [];
  const drive = slackDrive({ store: memory(), member: async () => true, auth: { token: async () => 'fixture' },
    drive: () => ({ findFolder: async name => { destinations.push(name); return null; } }) });
  const send = (ts, text) => {
    const { event, source } = signed(ts, text);
    return drive.followup(event, source);
  };
  await drive.intake({ ...signed('12.00', 'Save this PDF', { files: [pdf] }), files: [pdf], failed: [] });
  await send('11.00', folder + 'previous');
  await send('14.00', folder + 'current');
  await send('13.00', folder + 'obsolete');
  await send('13.50', 'retry upload');
  await send('15.00', 'retry upload');
  assert.deepEqual(destinations, [folder + 'current', folder + 'current']);
});

test('a duplicate PDF cannot replace a second signed attachment', async () => {
  const drive = slackDrive({ store: memory(), member: async () => true });
  const files = [pdf, { ...pdf, id: 'F2', slack_file_id: 'F2' }];
  const intake = (sent, downloaded) => drive.intake({
    ...signed('12.00', 'Save both PDFs', { files: sent }), files: downloaded, failed: [],
  });
  assert.match(await intake(files, [pdf, pdf]), /could not verify every attachment/);
  assert.match(await intake([pdf, pdf], files), /could not verify every attachment/);
  assert.match(await intake(files, files.slice().reverse()), /folder link/);
});

test('Drive verifies full workspace membership before filing a PDF', async t => {
  const axios = require('axios');
  const user = { id: 'U', team_id: 'T', is_email_confirmed: true };
  t.mock.method(axios, 'post', async () => ({ data: { ok: true, team_id: 'T' } }));
  t.mock.method(axios, 'get', async () => ({ data: { ok: true, user } }));
  const drive = slackDrive({ store: memory() });
  const intake = () => drive.intake({ ...signed('12.00', 'Save this PDF', { files: [pdf] }), files: [pdf], failed: [] });
  for (const flag of ['is_restricted', 'is_ultra_restricted', 'is_stranger', 'deleted']) {
    user[flag] = true;
    assert.match(await intake(), /could not verify/, flag);
    delete user[flag];
  }
  assert.match(await intake(), /folder link/);
});

test('a channel yes sent before the Teamwork preview cannot approve it', async () => {
  const fields = { project_id: '1', tasklist_id: '2', name: 'Proof the slides', start_date: '2026-12-16',
    due_date: '2026-12-17', assignee_ids: [], estimate_minutes: 20 };
  let checks = 0, receiptTs = '13.00';
  const handle = scopedTasks({ store: memory(), financial: () => false,
    post: async () => ({ data: { content: [{ type: 'text', text: JSON.stringify(fields) }] } }),
    identity: async () => { checks++; return null; } });
  const scopeNow = () => ({ revision: '1', actions: ['task'], resources: ['p'],
    catalog: { p: { type: 'teamwork', projectId: '1', title: 'Training', tasklists: { 2: 'Review' } } } });
  const send = (inboundTs, text, route) => handle({ decision: { route }, scopeNow, text,
    origin: { team: 'T', channel: 'C', user: 'U', direct: false, thread: '10.00', inboundTs },
    publish: async () => ({ ok: true, ts: receiptTs }) });
  await send('11.00', 'Make a task to proof the slides', 'new_task');
  await send('12.00', 'yes', 'followup');
  assert.equal(checks, 0);
  await send('14.00', 'yes', 'followup');
  assert.equal(checks, 1);
  receiptTs = null;
  await send('15.00', 'Make a second task', 'new_task');
  await send('16.00', 'yes', 'followup');
  assert.equal(checks, 1);
});

test('calendar confirmation checks the financial gate again before a write', async () => {
  let approved = true, writes = 0;
  const scheduler = createStaffScheduling({ store: memory(), serialize: (_, fn) => fn(), model: () => 'test',
    access: { calendarAttendee: async () => 'owner' }, auth: { token: async () => 'fixture' },
    financialApproved: () => approved, financial: text => text.includes('Payroll'),
    calendar: () => ({
      listTool: { definition: { name: 'list' }, execute: async () => ({ events: [{ id: 'one', summary: 'Payroll' }] }) },
      busyTool: { definition: { name: 'busy', input_schema: { properties: {} } } },
      proposal: async () => ({ action: 'cancel', description: 'Cancel Payroll' }),
      commit: async () => { writes++; approved = false; return {}; },
    }),
    loop: async (_, __, tools) => {
      await tools.list({});
      await tools.calendar_propose({ action: 'cancel', event_id: 'one' });
      return { response: { data: { content: [] } } };
    } });
  const request = signed('11.00', 'Cancel my payroll meeting');
  assert.match(await scheduler.handle(await appraised(request.event, 'calendar_edit'), request.source), /Reply.*confirm/);
  approved = false;
  const confirm = signed('12.00', 'yes');
  const result = await scheduler.handle(confirm.event, confirm.source);
  assert.equal(writes, 0);
  assert.doesNotMatch(result || '', /Payroll/);
  approved = true;
  const retry = signed('13.00', 'Cancel my payroll meeting');
  await scheduler.handle(await appraised(retry.event, 'calendar_edit'), retry.source);
  const again = signed('14.00', 'yes');
  const receipt = await scheduler.handle(again.event, again.source);
  assert.equal(writes, 1);
  assert.doesNotMatch(receipt, /Payroll/);
  assert.match(receipt, /change is complete/i);
});
