'use strict';

const { createHash } = require('node:crypto');
const { teamworkPages } = require('../runtime/brain/agency-directory');
const emailHash = email => createHash('sha256').update(email.trim().toLowerCase()).digest('hex');

async function staffDirectory(twGet) {
  const { rows } = await teamworkPages(twGet, '/projects/api/v3/people.json', 'people');
  const people = new Map();
  for (const person of rows) {
    if (!person.id || !person.inOwnerCompany || person.deleted || person.isClientUser || person.isServiceAccount ||
        typeof person.email !== 'string' || !person.email.trim().toLowerCase().endsWith('@limelightmarketing.com')) continue;
    const hash = emailHash(person.email);
    // Two employee records claiming the same mailbox cannot identify a unique person.
    if (people.has(hash) && people.get(hash)?.id !== person.id) people.set(hash, null);
    else people.set(hash, person);
  }
  return people;
}

function fullMember(user,id,team) {
  return Boolean(id && team && user?.id===id && user.team_id===team && user.is_email_confirmed===true &&
    !user.deleted && !user.is_bot && !user.is_app_user && !user.is_restricted && !user.is_ultra_restricted && !user.is_stranger);
}

function verifiedMember(user, id, team, bindings, people) {
  if (bindings?.workspace !== team || !fullMember(user,id,team)) return null;
  const entry = bindings.ids?.[id];
  const email = user.profile?.email;
  // Slack updates the profile version for routine edits, including status changes.
  // The version matters only when Slack withholds the current mailbox.
  if (!email && !(entry?.hash && Number.isInteger(user.updated) && entry.updated === user.updated)) return null;
  const hash = email ? emailHash(email) : entry.hash;
  const person = people.get(hash);
  if (!person || (entry && entry.person !== person.id)) return null;
  return { hash, person };
}

module.exports = { staffDirectory, verifiedMember, fullMember, emailHash };
