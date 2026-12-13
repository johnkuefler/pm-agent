'use strict';

function sharedClientNames(scope) {
  return [...new Set((scope?.resources || []).map(id => scope.catalog?.[id]?.clientName)
    .filter(name => typeof name === 'string' && name.trim()))];
}

// Only use aliases explicitly configured for this audience. A collision is a clarification,
// never a reason to send the question to the first matching client's records.
function resolveSpokenClient(question, scope, previous, decision) {
  if (previous?.confirmClient && sharedClientNames(scope).includes(previous.confirmClient) && confirmsClient(question)) {
    return { question: previous.confirmedQuestion };
  }
  const aliases = new Map();
  for (const id of scope?.resources || []) {
    const client = scope.catalog?.[id];
    if (!client?.clientName) continue;
    for (const name of [client.clientName, ...(client.voiceAliases || [])]) {
      if (typeof name !== 'string' || !name.trim()) continue;
      const key = name.trim().toLowerCase();
      if (!aliases.has(key)) aliases.set(key, new Set());
      aliases.get(key).add(client.clientName);
    }
  }
  if (!aliases.size) return { question };
  const keys = [...aliases.keys()].sort((a,b) => b.length - a.length)
    .map(key => key.replace(/[.*+?^$\{\}()|[\]\\]/g, '\\$&'));
  let ambiguous = false, matched = false;
  const normalized = question.replace(new RegExp('\\b(?:' + keys.join('|') + ')\\b', 'gi'), match => {
    const clients = aliases.get(match.toLowerCase());
    if (clients.size === 1) { matched = true; return [...clients][0]; }
    ambiguous = true;
    return match;
  });
  const names = sharedClientNames(scope);
  // If a new recognition error is outside the verified vocabulary, confirm a proper name
  // before looking up any records. A yes only resumes this single read in this session.
  const subject = !matched && !ambiguous && names.length === 1 && decision?.route==='brief'
    && /\b(?:on|with|about|for)\s+([A-Z][\p{L}'’.-]*(?:\s+[A-Z][\p{L}'’.-]*){0,4})[?!. ]*$/u.exec(question);
  if (subject) return { question, confirmClient: names[0],
    confirmedQuestion: question.slice(0, subject.index) + subject[0].replace(subject[1], names[0]) };
  return { question: normalized, ambiguous };
}

function confirmsClient(question) {
  return /^(?:yes|yeah|yep|correct|right|that's right)[.!\s]*$/i.test(question.trim());
}

module.exports = { sharedClientNames, resolveSpokenClient };
