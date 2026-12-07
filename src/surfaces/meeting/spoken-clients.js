'use strict';

function sharedClientNames(scope) {
  return [...new Set((scope?.resources || []).map(id => scope.catalog?.[id]?.clientName)
    .filter(name => typeof name === 'string' && name.trim()))];
}

// Only use aliases explicitly configured for this audience. A collision is a clarification,
// never a reason to send the question to the first matching client's records.
function resolveSpokenClient(question, scope, previous) {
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
  const subject = !matched && !ambiguous && names.length === 1 && /\b(?:rundown|latest|status|update|going on)\b/i.test(question)
    && /\b(?:on|with|about|for)\s+([A-Z][\p{L}'’.-]*(?:\s+[A-Z][\p{L}'’.-]*){0,4})[?!. ]*$/u.exec(question);
  if (subject) return { question, confirmClient: names[0],
    confirmedQuestion: question.slice(0, subject.index) + subject[0].replace(subject[1], names[0]) };
  return { question: normalized, ambiguous };
}

function requestsDocumentRead(text) {
  const request = text.trim().replace(/^(?:(?:hey|nora|well|okay|ok|then|and|please|sure|yeah|yes|great|so)\b[\s,!.]*)+/i, '')
    .replace(/^(?:(?:can|could|would|will|why don't)\s+you|i\s+(?:want|need)\s+you\s+to|i was talking about asking you to)\s+/i, '');
  return /^(?:please\s+)?(?:go\s+|take a\s+)?(?:look\s+(?:(?:it\s+)?up\s+in|in|at|through|up)|check(?:\s+in)?|read|search|pull\s+up|use)\s+(?:(?:their|the|our|that|its|client|agency)\s+){0,3}(?:wiki|confluence)\b/i.test(request);
}

function confirmsClient(question) {
  return /^(?:yes|yeah|yep|correct|right|that's right)[.!\s]*$/i.test(question.trim());
}

function documentPreface(text) {
  return requestsDocumentRead(text) && /(?:^|\s)(?:confluence|wiki)[\s.!?]*$/i.test(text)
    && !/\b(?:what|when|where|which|how|why|who)\b/i.test(text.replace(/\bwhy don't you\b/i, ''));
}

module.exports = { sharedClientNames, resolveSpokenClient, requestsDocumentRead, documentPreface, confirmsClient };
