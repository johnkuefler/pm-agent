'use strict';

const { audit, hash } = require('../../runtime/source-attestation');
const { slackMessageAllText } = require('./conversation-policy');

function authorizedZoomAppLink(body, attestation, bindings = '') {
  const event = body?.event;
  if (event?.type !== 'message' || event.channel_type !== 'im' || !event.bot_id || !event.app_id
    || !body.team_id || !event.channel || !attestation || attestation.provider !== 'slack'
    || !audit(attestation).complete_chain_verified) return null;
  const signed = attestation.source_snapshot;
  if (signed.team_id !== body.team_id || signed.event.channel !== event.channel
    || signed.event.ts !== event.ts || signed.event.app_id !== event.app_id
    || signed.event.bot_id !== event.bot_id || signed.event.channel_type !== 'im'
    || signed.event.meeting_message_hash !== hash(slackMessageAllText(event))) return null;

  // Bind the installed Zoom app and its bot to individual approved DMs in this workspace.
  const key = [body.team_id, event.app_id, event.bot_id, event.channel].join(':');
  if (!String(bindings).split(',').some(binding => binding.trim() === key)) return null;
  const candidates = slackMessageAllText(event).match(/https:\/\/[^\s<>|"]+/gi) || [];
  for (const candidate of candidates) {
    let url;
    try { url = new URL(candidate); } catch { continue; }
    if (url.username || url.password || url.port || !/^(?:[a-z0-9-]+\.)*zoom\.us$/i.test(url.hostname)
      || !/^\/j\/\d{9,11}\/?$/.test(url.pathname)) continue;
    // Forward only participant credentials. In particular, never forward a host's ZAK.
    const join = new URL(url.pathname, url.origin);
    if (url.searchParams.has('pwd')) join.searchParams.set('pwd', url.searchParams.get('pwd'));
    return join.href;
  }
  return null;
}

module.exports = { authorizedZoomAppLink };
