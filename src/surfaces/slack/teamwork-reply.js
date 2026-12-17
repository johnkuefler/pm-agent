'use strict';

const { fetchSlackChannelHistory, fetchSlackThread } = require('./web-api');

// Slack copies inline code with the delimiters intact. Unwrap only a whole
// standalone response, never a command embedded in a quote or other prose.
function decision(text) {
  let s = String(text || '').trim();
  if (s.length > 120) return null;
  const wrapped = s.match(/^(`{3}|`|\*\*|\*|_)\s*([^`*_\r\n]+?)\s*\1[.!]?$/);
  if (wrapped) s = wrapped[2];
  s = s.replace(/[\t \u00a0\u202f]+/g, ' ').trim().toLowerCase();
  const legacy = s.match(/^(confirm|cancel) (rollover|time) ([0-9a-f]{12})[.!]?$/);
  if (legacy) return { kind: legacy[2], cancel: legacy[1] === 'cancel', code: legacy[3] };
  if (/^(?:confirm|cancel) (rollover|time) [a-f0-9]{6,}\b/.test(s)) return { kind: s.split(' ')[1], invalid: true };
  if (/^(?:no|no thanks|cancel|cancel it|stop|hold off|never mind|nevermind)[.!]*$/.test(s)) return { cancel:true };
  if (/^(?:(?:yes|yep|yeah|ok|okay)[, ]+)?(?:yes|yep|yeah|go ahead|please do|do it|let’s do it|let's do it|proceed|confirm|confirmed|approved|looks good|run it|make the changes)(?:,? please)?[.!]*$/.test(s))
    return { cancel:false };
  return null;
}

// A short reply is meaningful only immediately after this exact question from
// Nora. An unsent review, a later topic or a different thread cannot consume it.
async function followsReview(event, pending, bot, history = fetchSlackChannelHistory, thread = fetchSlackThread, legacy = false) {
  if (!bot || !(legacy ? pending?.code : pending?.question) || Number(event.ts) <= Number(pending.ts)) return false;
  const messages = event.thread_ts
    ? await thread(event.channel, event.thread_ts, { oldest: pending.ts })
    : await history(event.channel, event.ts, 2);
  if (!Array.isArray(messages)) return false;
  const i = messages.findIndex(m => m.ts === event.ts);
  const prev = messages[i-1];
  if (!prev || prev.user !== bot || prev.edited || Number(prev.ts) <= Number(pending.ts)
    || (prev.thread_ts || null) !== (event.thread_ts || null) || messages[i].edited
    || messages[i].user !== event.user || messages[i].text !== event.text) return false;
  // The previous release sometimes replied that a real code was unknown.
  // Such a reply can only restore the question. It can never authorize a write.
  if (legacy) return String(prev.text).includes(pending.code);
  const normalize = s => String(s).replaceAll('&amp;', '&').replace(/\s+/g, ' ').trim();
  return normalize(prev.text).endsWith(normalize(pending.question));
}

module.exports = { decision, followsReview };
