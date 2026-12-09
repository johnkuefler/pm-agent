'use strict';

const { teamworkPages } = require('../runtime/brain/agency-directory');
const { digest } = require('./requester-calendar-auth');

async function calendarGuests({ query, team, twGet, slack, roster }) {
  const name = String(query || '').trim().toLowerCase();
  if (name.length < 2) return [];
  const { rows } = await teamworkPages(twGet, '/projects/api/v3/people.json', 'people');
  const verified = new Map(rows.filter(p => p.inOwnerCompany && !p.isClientUser && !p.deleted &&
    !p.isServiceAccount && p.email?.toLowerCase().endsWith('@limelightmarketing.com')).map(p => [digest(p.email), p]));
  const matches = new Map();
  function add(person, label) { matches.set(person.email, { name: label, email: person.email }); }
  for (const p of verified.values()) {
    const label = [p.firstName, p.lastName].filter(Boolean).join(' ');
    if (label.toLowerCase().includes(name) || p.email.toLowerCase() === name) add(p, label);
  }
  // People can use a different surname in Slack. Join verified identities before returning
  // an invitation address. Similar names alone cannot establish who owns a mailbox.
  const bindings = await roster();
  if (bindings?.workspace === team) {
    let cursor = '';
    for (let page = 0; page < 20; page++) {
      const data = await slack('users.list', { limit: 200, ...(cursor && { cursor }) }, 'get');
      for (const u of data.members || []) {
        if (u.team_id !== team || u.deleted || u.is_bot || u.is_app_user || u.is_restricted ||
            u.is_ultra_restricted || u.is_stranger || !u.is_email_confirmed) continue;
        const labels = [u.profile?.display_name, u.real_name, u.profile?.real_name].filter(Boolean);
        if (!labels.some(s => s.toLowerCase().includes(name)) && ![u.id.toLowerCase(), '<@' + u.id.toLowerCase() + '>'].includes(name)) continue;
        const binding = bindings.ids?.[u.id];
        const p = u.profile?.email ? verified.get(digest(u.profile.email)) :
          binding?.updated === u.updated && binding?.hash ? verified.get(binding.hash) : null;
        if (p && (u.profile?.email || p.id === binding.person)) add(p, labels[0] || p.firstName);
      }
      cursor = data.response_metadata?.next_cursor;
      if (!cursor) break;
      if (page === 19) throw new Error('Staff directory lookup was incomplete.');
    }
  }
  return Array.from(matches.values()).slice(0, 10);
}
module.exports = { calendarGuests };
