'use strict';

const { zoomLink } = require('../../integrations/zoom-meetings');
const { verifySlackRequest } = require('../../runtime/source-attestation');
const express = require('express');

function meetingIntent(input, slash = false, decision) {
  const text = String(input || '').trim().replace(/^nora[,\s]+/i, '').replace(/[’]/g, "'");
  if(!slash && decision){
    const links=text.match(/https?:\/\/[^\s<>|]+/gi)||[];
    if(decision.route==='meet_now' && !links.length)return {mode:'conversation'};
    if(!['join_now','take_notes'].includes(decision.route) || links.length!==1)return null;
    const link=zoomLink(links[0].replace(/[.,!?]+$/,''));
    return link?{url:link.url,mode:decision.route==='take_notes'?'listen':'conversation'}:null;
  }
  if (slash && /^meet(?:\s|$)/i.test(text)) return { topic: text.slice(4).trim(), mode: 'conversation' };
  const join = slash ? /^join\s+<?(https:\/\/[^>\s|]+)(?:\|[^>]+)?>?(?:\s+(--listen))?$/i.exec(text)
    : /^(?:(?:can|could|would|will) you\s+)?(?:please\s+)?(join(?: this| the)?(?: zoom| call| meeting)*(?: so we can talk)?|take notes (?:on|for)(?: this| the)?(?: zoom| call| meeting)*)[?:,\s]+<?(https:\/\/[^>\s|]+)(?:\|[^>]+)?>?[.!]?$/i.exec(text);
  if (join) {
    const link = zoomLink(slash ? join[1] : join[2]);
    if (!link) return null;
    return { url: link.url, mode: (slash ? join[2] : /^take notes/i.test(join[1])) ? 'listen' : 'conversation' };
  }
  if (!slash && /^(?:let's talk(?: through (?:it|this))?|can we hop on a call|(?:please )?start a zoom(?: so we can talk)?)[?.!]*$/i.test(text)) return { mode: 'conversation' };
  return null;
}
const escape = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
function meetingMessage(key, m) {
  const states = { requested: 'Creating the room', room_created: 'Room created', bot_requested: 'Nora is joining',
    waiting_for_admission: 'Nora is waiting for admission', in_call: 'Nora is in the call', ended: 'Nora left', failed: 'Meeting setup failed', cancelled: 'Cancelled' };
  const state = m.issue || states[m.state];
  const label = m.state === 'in_call' ? (m.muted ? ' · voice muted' : ' · voice on') : '';
  const text = m.topic + '\n' + state + label;
  const buttons = [];
  if (m.room?.url && !['ended','failed','cancelled'].includes(m.state)) buttons.push({ type: 'button',
    text: { type: 'plain_text', text: 'Join Zoom' }, url: m.room.url, action_id: 'nora_zoom_open' });
  if (m.bot && !['ended','failed','cancelled'].includes(m.state)) {
    for (const [action, name] of [[m.muted ? 'unmute' : 'mute', m.muted ? 'Unmute Nora' : 'Mute Nora'], ['end', "End Nora's participation"]]) {
      buttons.push({ type: 'button', text: { type: 'plain_text', text: name }, action_id: 'nora_zoom_' + action, value: key });
    }
  }
  return { text: escape(text), blocks: [{ type: 'section', text: { type: 'plain_text', text } },
    ...(buttons.length ? [{ type: 'actions', elements: buttons }] : [])], unfurl_links: false, unfurl_media: false };
}
function registerCommands(app, { track, reserve, run, unavailable, control, scope }) {
  const form = express.urlencoded({ extended: false, limit: '64kb', verify: (req, _res, buf) => { req.rawBody = buf; } });
  function signed(req) {
    return verifySlackRequest({ body: {}, rawBody: req.rawBody, timestamp: req.get('x-slack-request-timestamp'),
      signature: req.get('x-slack-signature'), signingSecret: process.env.SLACK_SIGNING_SECRET }).cryptographically_verified === true;
  }
  app.post('/slack/nora/commands', form, async (req, res) => {
    if (!signed(req)) return res.sendStatus(401);
    const b = req.body;
    const origin = { team: b.team_id, user: b.user_id, channel: b.channel_id, direct: b.channel_name === 'directmessage' && /^D/.test(b.channel_id) };
    if (b.command !== '/nora' || !scope(origin)?.actions.includes('meet')) return res.json({ response_type: 'ephemeral', text: 'Nora meeting access is unavailable here.' });
    const intent = meetingIntent(b.text, true);
    if (!intent || !b.trigger_id) return res.json({ response_type: 'ephemeral', text: 'Use /nora meet [topic] or /nora join <Zoom link> [--listen].' });
    // Persist admission before acknowledging. A restart can now finish the provider work in tick().
    const timeout = setTimeout(() => { if (!res.headersSent) res.sendStatus(503); }, 2200);
    try {
      const { key, sharedRequest } = await reserve(origin, b.trigger_id, intent);
      if (!res.headersSent) {
        if (sharedRequest) res.json({ response_type: 'ephemeral', text: 'Nora already has a request for the Zoom link you supplied.' });
        else res.status(200).end();
      }
      if (!sharedRequest) track('nora-meeting-command', () => run(key));
    } catch {
      if (!res.headersSent) res.json({ response_type: 'ephemeral', text: unavailable(origin, intent) });
    } finally { clearTimeout(timeout); }
  });
  app.post('/slack/nora/actions', form, (req, res) => {
    if (!signed(req)) return res.sendStatus(401);
    let p;
    try { p = JSON.parse(req.body.payload); } catch { return res.sendStatus(400); }
    const action = p.actions?.[0];
    if (p.type !== 'block_actions' || !action) return res.sendStatus(400);
    res.status(200).end();
    if (action.action_id === 'nora_zoom_open') return;
    if (!/^nora_zoom_(mute|unmute|end)$/.test(action.action_id) || !/^collab:meeting:[a-f0-9]{64}$/.test(action.value)) return;
    track('nora-meeting-control', () => control(action.value, action.action_id.slice(10), {
      team: p.team?.id, user: p.user?.id, channel: p.channel?.id }));
  });
}
module.exports = { meetingIntent, meetingMessage, registerCommands };
