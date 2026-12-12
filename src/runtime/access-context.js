'use strict';

const { createHash } = require('node:crypto');
const own = (obj, key) => obj && Object.hasOwn(obj, key) ? obj[key] : undefined;
const list = value => Array.isArray(value) ? value.filter(v => typeof v === 'string') : [];
function policy(variable = 'NORA_COLLAB_POLICY') {
  if (!process.env[variable]) return null;
  const cfg = JSON.parse(process.env[variable]);
  if (!cfg.workspace || !cfg.version || !cfg.actors || !cfg.resources) throw new Error('Incomplete collaboration policy');
  return cfg;
}
function slackScope(cfg, { team, user, channel, direct }) {
  if (!cfg || team !== cfg.workspace || !user || !channel) return null;
  const actor = own(cfg.actors, user);
  if (!actor || actor.revoked || (direct && actor.dmChannel && actor.dmChannel !== channel)) return null;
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
// A group DM never inherits one member's private grants. Unbound groups
// can still ask for ideas using the conversation they already share.
function groupReadScope(cfg, origin, enabled) {
  const {team, channel, user} = origin;
  if (!team || !channel || !user || (cfg && team !== cfg.workspace)
      || own(cfg?.actors,user)?.revoked || own(cfg?.channels,channel)?.revoked) return null;
  const shared = enabled && slackScope(cfg, {...origin, direct:false});
  const resources = shared?.resources || [];
  const catalog = Object.fromEntries(resources.map(id => [id, shared.catalog[id]]));
  return {...seal(cfg || {}, resources, [], [team,channel]), catalog};
}
// A verified private job has its own signed request. The optional channel
// follow-up rollout is unrelated to its destination or permissions.
function deliveryRevision(cfg,origin,revision) {
  if(!origin.direct || !cfg)return revision(origin);
  if(origin.team!==cfg.workspace)return null;
  const actor=own(cfg.actors,origin.user);
  if(!actor)return revision(origin);
  if(actor.revoked || actor.dmChannel!==origin.channel)return null;
  if(actor.existingSlackTools!==true)return revision(origin);
  return slackScope(cfg,origin)?.revision || null;
}
function meetingScope(cfg, request, roster) {
  if (!cfg || !request) return null;
  const origin = slackScope(cfg, request);
  if (!origin) return null;
  // Only public-to-all-attendees resources explicitly assigned by the administrator travel to
  // audio. DM history, Slack thread history and display names never establish a meeting grant.
  const shared = own(cfg.meetings, request.roomId) || cfg.meetingDefault;
  if (!shared || shared.revoked) return seal(cfg, [], [], ['meeting', request.roomId]);
  // An account-restricted room loses private reads as soon as an unknown listener joins.
  const present = [...(roster?.values() || [])].filter(person => person.present);
  const restricted = Object.hasOwn(shared, 'allowedZoomAccounts');
  const verified = present.length > 0 && present.every(person => typeof person.stableId === 'string'
    && list(shared.allowedZoomAccounts).includes(person.stableId));
  const resources = !restricted || verified ? list(shared.resources) : [];
  return seal(cfg, origin.resources.filter(k => resources.includes(k)), [], ['meeting', request.roomId]);
}
function enrolled(cfg, origin) {
  if (!cfg) return false;
  if (cfg.incremental !== true) return true;
  return cfg.workspace === origin.team && (origin.direct ? Object.hasOwn(cfg.actors, origin.user || '') :
    Object.hasOwn(cfg.channels || {}, origin.channel || ''));
}
function seal(cfg, resources, actions, audience) {
  const revision = createHash('sha256').update(JSON.stringify([cfg, audience, resources, actions])).digest('hex');
  return { revision, resources, actions, audience, catalog: cfg.resources };
}
module.exports = { deliveryRevision, groupReadScope, policy, slackScope, meetingScope, enrolled };
