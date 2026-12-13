'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { agencyAccess } = require('../../src/runtime/brain/agency-access');
const { digest } = require('../../src/integrations/requester-calendar-auth');

function directory() {
  const employee = { id: 12, email: 'member@limelightmarketing.com', inOwnerCompany: true };
  const member = { id: 'U', team_id: 'T', updated: 22, is_email_confirmed: true,
    profile: { email: 'Member@LimeLightMarketing.com', display_name: 'Slack alias' } };
  const bindings = { workspace: 'T', ids: { U: { person: 12, hash: digest(employee.email), updated: 11 } } };
  const people = [employee];
  const calls = [];
  const access = agencyAccess({ db: { getState: async () => bindings }, twGet: async () => ({people}),
    slack: async method => { calls.push(method); return method === 'users.list' ? {members:[member]} : {user:member}; } });
  return { access, employee, member, bindings, people, calls };
}

test('live mailbox survives status edits and matches the current employee on each surface', async () => {
  const { access, employee, member, bindings, calls } = directory();
  assert.equal(await access.calendarAttendee('U','T'), digest(employee.email));
  assert.deepEqual(calls, ['users.info']);
  assert.equal((await access.calendarGuests('Slack alias','T'))[0].email, employee.email);
  delete bindings.ids.U;
  assert.deepEqual(await access.slackAudience({direct:true,user:'U',team:'T'}), ['U']);
  employee.deleted = true;
  assert.equal(await access.calendarAttendee('U','T'), null);
  assert.deepEqual(await access.calendarGuests('Slack alias','T'), []);
  member.updated++;
  assert.equal(await access.staff(['U'],'T'), false);
});

test('a confirmed full Slack member can read an enabled guide without a Teamwork identity', async()=>{
  const {member,people,access,calls}=directory();
  people.length=0;
  const read=()=>access.guideMember('U','T','limelightmarketing.com');
  assert.equal(await read(),false);
  Object.assign(member,{deleted:false,is_bot:false,is_restricted:false,is_ultra_restricted:false});
  assert.equal(await read(),true);
  assert.deepEqual(calls,['users.info','users.info']);
  assert.equal(await access.staff(['U'],'T'),false);
  assert.equal(await access.calendarAttendee('U','T'),null);
  for(const key of ['is_stranger','is_bot','is_app_user','deleted','is_restricted','is_ultra_restricted']){
    member[key]=true;
    assert.equal(await read(),false,key);
    member[key]=false;
  }
  assert.equal(await access.guideMember('U','other','limelightmarketing.com'),false);
  assert.equal(await access.guideMember('other','T','limelightmarketing.com'),false);
  member.is_email_confirmed=false;
  assert.equal(await read(),false);
  member.is_email_confirmed=true;
  for(const email of [null,'hello@limelightmarketing.com.invalid','me@sub.limelightmarketing.com','@limelightmarketing.com','a@b@limelightmarketing.com']){
    member.profile.email=email;
    assert.equal(await read(),false);
  }
});

test('hidden email requires the original profile version and active bound person', async () => {
  const { access, member, bindings } = directory();
  delete member.profile.email;
  assert.equal(await access.staff(['U'],'T'), false);
  member.updated = bindings.ids.U.updated;
  assert.ok(await access.calendarAttendee('U','T'));
  bindings.ids.U.person++;
  assert.equal(await access.staff(['U'],'T'), false);
  delete bindings.ids.U;
  assert.equal(await access.staff(['U'],'T'), false);
});

test('ineligible Slack and Teamwork accounts cannot use a stale or current binding', async () => {
  for (const flag of ['deleted','is_bot','is_app_user','is_restricted','is_ultra_restricted','is_stranger',
    'is_email_confirmed','team_id','id']) {
    const { access, member } = directory();
    member[flag] = flag === 'is_email_confirmed' ? false : true;
    assert.equal(await access.calendarAttendee('U','T'), null, flag);
  }
  for (const flag of ['deleted','isClientUser','isServiceAccount','inOwnerCompany']) {
    const { access, employee } = directory();
    employee[flag] = flag !== 'inOwnerCompany';
    assert.equal(await access.staff(['U'],'T'), false, flag);
  }
});

test('rejects mailbox conflicts, reassigned accounts, wrong workspaces and mixed audiences', async () => {
  const { access, employee, people, member, bindings } = directory();
  people.push({...employee,id:13});
  assert.equal(await access.calendarAttendee('U','T'), null);
  assert.deepEqual(await access.calendarGuests('Slack alias','T'), []);
  people.pop();
  bindings.ids.U.person++;
  assert.equal(await access.staff(['U'],'T'), false);
  delete bindings.ids.U;
  assert.equal(await access.staff(['U','someone-else'],'T'), false);
  assert.equal(await access.staff(['U'],'another workspace'), false);
  member.profile.email = employee.email = 'member@external.example';
  assert.equal(await access.calendarAttendee('U','T'), null);
});
