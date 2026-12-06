'use strict';

const { createHash } = require('node:crypto');
const own = (obj, key) => obj && Object.hasOwn(obj, key) ? obj[key] : undefined;
const list = value => Array.isArray(value) ? value.filter(v => typeof v === 'string') : [];
function policy() {
  if (!process.env.NORA_COLLAB_POLICY) return null;
  const cfg = JSON.parse(process.env.NORA_COLLAB_POLICY);
  if (!cfg.workspace || !cfg.version || !cfg.actors || !cfg.resources) throw new Error('Incomplete collaboration policy');
  return cfg;
}
function slackScope(cfg, { team, user, channel, direct }) {
  if (!cfg || team !== cfg.workspace || !user || !channel) return null;
  const actor = own(cfg.actors, user);
  if (!actor || actor.revoked) return null;
  const groups = list(actor.groups).map(key => own(cfg.groups, key)).filter(g => g && !g.revoked);
  const granted = new Set([actor, ...groups].flatMap(g => list(g.resources)));
  // A channel binding explicitly declares what is safe for every reader, including unknown readers.
  const audience = direct ? actor : own(cfg.channels, channel);
  if (!audience || audience.revoked) return null;
  const resources = [...granted].filter(k => own(cfg.resources, k) && (direct || list(audience.resources).includes(k))).sort();
  const actions = [...new Set([actor, ...groups].flatMap(g => list(g.actions)))]
    .filter(k => direct || list(audience.actions).includes(k)).sort();
  return seal(cfg, resources, actions, [team, direct ? user : channel]);
}
function meetingScope(cfg, request) {
  if (!cfg || !request) return null;
  const origin = slackScope(cfg, request);
  if (!origin) return null;
  // Only public-to-all-attendees resources explicitly assigned by the administrator travel to
  // audio. DM history, Slack thread history and display names never establish a meeting grant.
  const shared = own(cfg.meetings, request.roomId) || cfg.meetingDefault;
  if (!shared || shared.revoked) return seal(cfg, [], [], ['meeting', request.roomId]);
  return seal(cfg, origin.resources.filter(k => list(shared.resources).includes(k)), [], ['meeting', request.roomId]);
}
function seal(cfg, resources, actions, audience) {
  const revision = createHash('sha256').update(JSON.stringify([cfg, audience, resources, actions])).digest('hex');
  return { revision, resources, actions, audience, catalog: cfg.resources };
}
module.exports = { policy, slackScope, meetingScope };
