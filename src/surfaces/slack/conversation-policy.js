'use strict';

// How Nora reads an inbound Slack message and distinguishes a greeting from a work request.
//
// Pure functions only. No network, no database, no module state. Everything here is decided from
// the message text and the mode, which is what makes this layer cheap to test exhaustively.

function isCalendarEdit(text) {
  const q=String(text || '').trim();
  return /^(?:(?:hey\s+)?nora[, ]+)?(?:(?:can|could|would|will) you\s+)?(?:please\s+)?(?:move|reschedule|shift|push|schedule|book)\b[^.!?\n]{0,130}\b(?:meetings?|calls?|calendar events?|appointments?)\b/i.test(q)
    && !/\b(?:tasks?|teamwork|todos?)\b/i.test(q);
}

function isLightweightSocialSlackMessage(text) {
  const normalized = String(text || '').trim().toLowerCase().replace(/\s+/g, ' ');
  if (!normalized || normalized.length > 120 || /https?:\/\//.test(normalized)) return false;
  return /^(?:(?:good\s+)?(?:morning|afternoon|evening)|hello|hi|hey)(?:[,\s]+(?:there|nora|everyone|everybody|all|team))?[!,. ]*$/.test(normalized)
    || /^(thanks|thank you|ty|appreciate it|good night|goodnight|have a good (night|evening|weekend)|nice work|great work|good work)(?:\s+for\s+[^?]{1,80})?[!.]*$/.test(normalized)
    || /^(?:whew|oof|ugh|man|wow)[,!.' ]*(?:(?:what|such) a )?(?:long|rough|busy|wild|crazy|weird|hard|good|great) day[!.]*$/.test(normalized)
    || /^(?:it'?s|its|today was|that was)(?: been)? (?:a )?(?:long|rough|busy|wild|crazy|weird|hard|good|great) day[!.]*$/.test(normalized);
}

function slackEmptyReplyFallback(text, conversationPolicy, {
  sentSlack = false, queuedSelf = false, wroteLive = false,
} = {}) {
  if (sentSlack) return 'Sent.';
  if (queuedSelf) return 'Queued for myself.';
  if (wroteLive) return 'Done, the requested change is verified.';

  const normalized = String(text || '').trim().toLowerCase().replace(/\s+/g, ' ');
  if (conversationPolicy?.lightweightSocial) {
    if (/^(?:good\s+)?morning\b/.test(normalized)) return 'good morning';
    if (/^(?:good\s+)?afternoon\b/.test(normalized)) return 'good afternoon';
    if (/^(?:good\s+)?evening\b/.test(normalized)) return 'good evening';
    if (/^(?:hello|hi|hey)\b/.test(normalized)) return 'hey';
    if (/^(?:thanks|thank you|ty|appreciate it)\b/.test(normalized)) return 'of course';
    if (/^(?:good night|goodnight|have a good night)\b/.test(normalized)) return 'good night';
    if (/\bday\b/.test(normalized)) return 'yeah, it has been a day';
  }
  if (conversationPolicy?.boundedConversation) {
    return 'I lost my response on that one, try me again.';
  }
  return "I understood that, but I couldn't complete the action cleanly just now. You don't need to rephrase it, I'll need to retry the action.";
}

function slackConversationPolicy(text, mode = 'normal') {
  const lightweightSocial = mode === 'normal' && isLightweightSocialSlackMessage(text);
  const boundedConversation = lightweightSocial;
  return {
    lightweightSocial,
    boundedConversation,
    attachLiveTools: !boundedConversation,
  };
}

// Flatten a Slack message into one searchable string: text plus attachment text/links and any
// block text or button URLs. The Zoom app puts its join link in a button or attachment as often
// as in the message text, so a bare event.text scan would miss it.
function slackMessageAllText(event) {
  const parts = [event.text || ''];
  for (const a of (event.attachments || [])) parts.push(a.text || '', a.fallback || '', a.title_link || '', a.title || '');
  for (const b of (event.blocks || [])) {
    if (b.text && b.text.text) parts.push(b.text.text);
    if (b.url) parts.push(b.url);
    if (b.accessory && b.accessory.url) parts.push(b.accessory.url);
    for (const el of (b.elements || [])) { if (el.url) parts.push(el.url); if (el.text && el.text.text) parts.push(el.text.text); if (typeof el.text === 'string') parts.push(el.text); }
    for (const f of (b.fields || [])) parts.push(f.text || '');
  }
  return parts.join(' ');
}

function slackResponseModel(text, mode = 'normal') {
  const normalized = String(text || '').trim().toLowerCase().replace(/[\u2019']/g, '').replace(/\s+/g, ' ');
  const deepWork = /\b(analy[sz]e|analysis|strategy|strategic|plan|planning|trade-?offs?|recommend|recommendation|draft|write|rewrite|review|investigate|root cause|compare|prioriti[sz]e|risk assessment|explain|why)\b/.test(normalized);
  const fastBoundedTurn = mode === 'normal' && normalized.length <= 1200
    && !/https?:\/\//.test(normalized) && !deepWork;
  return fastBoundedTurn ? 'claude-sonnet-4-6' : 'claude-opus-4-8';
}

// Build a session key that scopes conversation history correctly.
// - DMs: per-channel (a DM channel = one conversation)
// - Channel threads: per-thread (so distinct threads in same channel don't bleed)
// - Top-level channel messages: per (channel, USER). One person's sequential top-level messages
//   share a key so the back-and-forth accumulates (continuity), but two DIFFERENT people's parallel
//   top-level exchanges never share a transcript. That second part is a SECURITY boundary, not just
//   tidiness: financial access is per-user, so an approved user's reply (with real dollar figures)
//   must never sit in-context when an UNapproved user speaks next in the same channel.
function slackSessionKey(channel, threadTs, channelType, user = '') {
  if (channelType === 'im' || channelType === 'mpim') return `dm:${channel}`;
  if (threadTs) return `thread:${channel}:${threadTs}`;
  return `channel:${channel}:${user}`;
}

function stripSlackLookupNarration(value) {
  const reply = String(value || '').trim();
  if (!reply) return reply;
  // A provider can occasionally echo an old conversational pattern even though the live prompt
  // forbids it. Remove a leading lookup-status sentence; if that was the entire response, the
  // ordinary empty-response recovery below will produce an honest terminal answer instead.
  const leading = reply.match(/^\s*([^\n]{1,140}?(?:[.!?…]+|\n+))\s*([\s\S]*)$/);
  if (!leading) return reply;
  const sentence = leading[1].trim();
  const progressOpener = /^(?:on it|one sec(?:ond)?|give me a sec(?:ond)?|let me (?:check|look|pull)|i(?:'ll| will) (?:check|look|pull|fetch|review|try))\b/i;
  const lookupActivity = /\b(?:check(?:ing)?|look(?:ing)?|pull(?:ing)?|fetch(?:ing)?|review(?:ing)?|try(?:ing)?|live details|teamwork|page|list|search)\b/i;
  return progressOpener.test(sentence) && lookupActivity.test(sentence)
    ? leading[2].trim() : reply;
}

// Mention markup is stripped upstream. A quote in history must not turn
// ambient chat into a direct invitation, so use the event flag only.
function slackCommunicationRule(directMention, expression) {
  if (directMention !== true) return 'Send only a useful answer, new result, actionable blocker, requested deliverable, material correction,\nor one decision question. Otherwise return [silence].';
  return [
    'The latest sender explicitly tagged you in Slack. Answer them directly.',
    'A greeting, playful tease, compliment or personal invitation addressed to you deserves a short reply in words, even without a question.',
    expression?.allowBanter
      ? 'When invited to joke, riff on their premise in one witty line at your own expense. Start directly with the joke. No "Ha", "Haha", polite refusal or sign-off.'
      : 'For a social invitation or compliment, give a plain, neutral acknowledgment. No jokes, teasing, wordplay or emoji.',
    'Use only this exchange for banter. Never turn banter into tools, tasks or claims of real-world action. Keep jokes away from private information, recording, actual attendance and promises. Respond sincerely to serious concerns.',
    'Keep [silence] for a bare acknowledgment, a request for no reply, a passing reference or a message clearly addressed to someone else.',
  ].join(' ');
}

function slackReplyRequestsSilence(value) {
  return /(?:^|\n)\s*\[(?:silence|no reply|nothing)\]\s*(?:$|\n)/i.test(String(value || ''));
}

// Cheap heuristic to drop obvious non-Nora-directed chatter before spending a Claude call.
// Returns true if the message is clearly not for Nora (acknowledgments, emoji-only, side chatter).
function isObviouslyNotForNora(text, botUserId) {
  const trimmed = (text || '').trim();
  if (/^(?:why|how|who|when|yes|no)[?!.]*$/i.test(trimmed)) return false;
  // Very short messages, usually "ok", "lol", "yes", reactions
  if (trimmed.length < 4) return true;
  // Strip Slack-style :emoji: codes and unicode emoji; if there's nothing meaningful left, skip
  const stripped = trimmed
    .replace(/:[a-z0-9_+-]+:/gi, '')
    .replace(/\p{Extended_Pictographic}/gu, '')
    .replace(/\s+/g, '');
  if (stripped.length < 4) return true;
  // Mentions another user but not Nora, so the message is directed elsewhere
  const mentions = trimmed.match(/<@[A-Z0-9]+>/g) || [];
  if (mentions.length > 0 && botUserId && !mentions.some(mention => mention.includes(botUserId))) {
    return true;
  }
  return false;
}

function slackDeliverySegments(value, { boundedConversation = false } = {}) {
  const parts = String(value || '').split(/\n?\s*<split>\s*\n?/i)
    .map(segment => segment.trim()).filter(Boolean).slice(0, 3);
  // Double-texting is acceptable for a tiny social exchange. Operational work must arrive as one
  // complete answer so a person never has to assemble Nora's reasoning across several messages.
  return boundedConversation ? parts : (parts.length ? [parts.join('\n\n')] : []);
}

function slackThreadHasNoraReply(parent, replies, botUserId) {
  const nora = String(botUserId || '');
  if (!nora) return false;
  // For a top-level mention, every thread reply necessarily follows the mention. For a later
  // thread-broadcast mention, reply_users may include Nora because of an older reply; require an
  // actual Nora reply timestamp after this specific mention instead.
  if (!parent?.thread_ts
    && (parent?.reply_users || []).some(user => String(user) === nora)) return true;
  const mentionTs = Number.parseFloat(String(parent?.ts || '0')) || 0;
  return (Array.isArray(replies) ? replies : []).some(reply =>
    String(reply?.ts || '') !== String(parent?.ts || '')
    && String(reply?.user || '') === nora
    && (Number.parseFloat(String(reply?.ts || '0')) || 0) > mentionTs);
}

module.exports = {
  isCalendarEdit,
  isLightweightSocialSlackMessage,
  slackEmptyReplyFallback,
  slackConversationPolicy,
  isObviouslyNotForNora,
  slackMessageAllText,
  slackResponseModel,
  slackSessionKey,
  stripSlackLookupNarration,
  slackReplyRequestsSilence,
  slackCommunicationRule,
  slackDeliverySegments,
  slackThreadHasNoraReply,
};
