'use strict';

const { staffDirectory, verifiedMember } = require('./staff-directory');

async function calendarGuests({ query, team, twGet, slack, roster }) {
  const name = String(query || '').trim().toLowerCase();
  if (name.length < 2) return [];
  const verified = await staffDirectory(twGet);
  const matches = new Map();
  function add(person, label) { matches.set(person.email, { name: label, email: person.email }); }
  for (const p of verified.values()) {
    if (!p) continue;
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
        const labels = [u.profile?.display_name, u.real_name, u.profile?.real_name].filter(Boolean);
        if (!labels.some(s => s.toLowerCase().includes(name)) && ![u.id.toLowerCase(), '<@' + u.id.toLowerCase() + '>'].includes(name)) continue;
        const member = verifiedMember(u, u.id, team, bindings, verified);
        if (member) add(member.person, labels[0] || member.person.firstName);
      }
      cursor = data.response_metadata?.next_cursor;
      if (!cursor) break;
      if (page === 19) throw new Error('Staff directory lookup was incomplete.');
    }
  }
  return Array.from(matches.values()).slice(0, 10);
}
module.exports = { calendarGuests };
