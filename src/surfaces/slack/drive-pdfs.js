'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const axios = require('axios');
const attestation = require('../../runtime/source-attestation');
const { keyFor } = require('../../runtime/collaboration-store');
const { fullMember } = require('../../integrations/staff-directory');
const { requesterDrive, folderLink, DriveRequestError } = require('../../integrations/requester-drive');

const DAY = 86400000;
const pdf = f => f.mimetype === 'application/pdf' || /\.pdf$/i.test(f.name || f.original_name || f.filename || '');
function destination(text) {
  const input = String(text || '').trim().replace(/^<@[A-Z0-9]+>\s*/, '');
  const m = input.match(/^(?:(?:hey\s+)?nora[, ]+)?(?:(?:can|could|would) you\s+)?(?:please\s+)?(?:upload|save|add|put|file|drop|move|copy)\s+(?:(?:this|these|the|my|both)(?:\s+(?:attached\s+)?(?:pdfs?|files?|attachments?|documents?))?|it|them|pdfs?)(?:\s+(?:for me))?(?:\s+(?:in(?:to)?|to|under|on)\s+(.+?))?[.!? ]*$/i);
  if (!m) return null;
  return (m[1] || '').replace(/\s+(?:please|for me)[.!? ]*$/i, '')
    .replace(/^(?:this |the )?(?:google drive |drive )?folder\s*:?\s+(?=<?https:\/\/drive\.google\.com\/)/i, '').trim();
}
function filingEvent(e) {
  if (e?.channel_type !== 'im' || !e.files?.some(pdf)) return false;
  return destination(e.text) !== null || folderLink(e.text) !== null ||
    /^(?:(?:hey\s+)?nora[, ]+)?(?:(?:can|could|would) you\s+)?(?:please\s+)?(?:upload|file|save)\b/i.test(String(e.text || '').trim());
}
function signedActor(e, source) {
  if (e.channel_type !== 'im' || e.bot_id || e.app_id || !attestation.audit(source).complete_chain_verified || source.provider !== 'slack') return null;
  const s = source.source_snapshot, v = s.event;
  if (v.channel_type !== 'im' || v.channel !== e.channel || v.user !== e.user || v.ts !== e.ts || v.thread_ts !== (e.thread_ts || null) ||
      v.text_sha256 !== attestation.hash(e.text || '') || !s.team_id || !e.user) return null;
  return s.team_id + '/' + e.user;
}
async function teamMember(actor) {
  const [team, user] = actor.split('/');
  const headers = { Authorization: 'Bearer ' + process.env.SLACK_BOT_TOKEN };
  const [workspace, profile] = await Promise.all([
    axios.post('https://slack.com/api/auth.test', {}, { headers, timeout: 5500, maxRedirects: 0 }),
    axios.get('https://slack.com/api/users.info', { headers, params: { user }, timeout: 5500, maxRedirects: 0 })]);
  return workspace.data.ok && workspace.data.team_id === team && profile.data.ok && fullMember(profile.data.user, user, team);
}

function slackDrive({ store, auth, member = teamMember, drive = requesterDrive, directory, hints = async () => [] }) {
  const pending = (actor, e) => keyFor('drivepending', [actor, e.channel, e.thread_ts || '']);
  const signIn = async actor => 'Connect your Google Drive once, then follow the instructions to finish in this DM. <' +
    await auth.start(actor) + '|Connect Google Drive>';
  async function run(key, actor, followupTs) {
    const job = await store.read(key);
    if (!job || job.expires <= Date.now() || job.actor !== actor) return 'Please attach the PDF again and include the destination folder.';
    if (followupTs && Number(followupTs) < Number(job.targetTs)) return null;
    if (job.done) return job.done;
    if (!job.target || /^(?:the\s+)?(?:google\s+)?drive$/i.test(job.target)) return 'Which Drive folder should I use? Paste its folder link here.';
    try {
      const token = await auth.token(actor);
      if (!token) return await signIn(actor);
      const api = drive(token);
      const folder = await api.findFolder(job.folder ? 'https://drive.google.com/drive/folders/' + job.folder.id +
        (job.folder.resourceKey ? '?resourcekey=' + job.folder.resourceKey : '') : job.target, await hints());
      if (!folder) return 'I could not identify one destination from that name. Paste the Drive folder link here and I’ll use this attachment.';
      // Reserve Google IDs before the first write. Concurrent handlers, timeouts and
      // partially completed batches retry the same file IDs under the same actor.
      const proposed = job.ids || await api.generateIds(job.files.length);
      if (proposed?.length !== job.files.length) throw new Error('Invalid Drive IDs');
      const claim = await store.update(key, v => !v?.ids && v?.target === job.target && v.expires > Date.now() ? { ...v, ids: proposed, folder } : null);
      const active = claim.value;
      if (!active || active.folder?.id !== folder.id || active.actor !== actor || active.expires <= Date.now()) return 'The destination changed. Reply “retry upload” to use the current request.';
      const links = [];
      for (const [index, file] of active.files.entries()) {
        const bytes = await fs.readFile(path.join(directory(), file.inbox_id + '__' + file.filename));
        links.push(await api.upload(folder, active.ids[index], file, bytes));
      }
      const done = 'Saved to ' + folder.name + '. ' + links.join('\n');
      await store.update(key, v => ({ ...v, done }));
      return done;
    } catch (error) {
      if (error instanceof DriveRequestError) return error.message;
      if ([403,404].includes(error.response?.status)) return 'Google did not allow this upload with your account. Check your folder access. To use a different folder, DM the PDF with its link.';
      return 'I could not verify the upload. Reply “retry upload” and I’ll check again.';
    }
  }
  async function intake({ event, files, failed, source }) {
    if (!filingEvent(event)) return null;
    const actor = signedActor(event, source);
    if (!actor || !await member(actor)) return 'I could not verify your Slack workspace membership for this upload.';
    const ids = source.source_snapshot.event.file_ids;
    const received = files.map(f => f.slack_file_id).sort();
    if (failed.length || !files.every(pdf) || !ids.length || files.length !== ids.length ||
        new Set(ids).size !== ids.length || !ids.every((id, i) => received[i] === id)) return 'Please send the PDFs together in a new message. I could not verify every attachment.';
    const key = keyFor('drivejob', [actor, event.channel, event.ts]);
    const target = folderLink(event.text) ? event.text : destination(event.text);
    await store.update(key, v => v ? null : { actor, files, target, expires: Date.now() + DAY });
    await store.update(pending(actor,event), v => Number(v?.ts) >= Number(event.ts) ? null : { key, ts: event.ts, expires: Date.now() + DAY });
    return run(key, actor);
  }
  async function followup(e, source) {
    if (e.channel_type !== 'im' || e.files?.length || e.subtype || e.type !== 'message') return null;
    const text = (e.text || '').trim();
    const missingPdf = require('./turn').turn(e)?.route==='filing' && !folderLink(text);
    if (missingPdf && signedActor(e,source)) return 'Attach the PDF here with the destination Drive folder link and I can file it using your folder permissions.';
    const proof = text.match(/^connect drive ([a-f0-9]{36})$/i);
    const cmd = /^(connect drive|disconnect drive|retry upload)$/i.test(text);
    if (!cmd && !proof && !folderLink(text)) return null;
    const actor = signedActor(e, source);
    if (!actor || !await member(actor)) return 'I could not verify this Drive request.';
    if (/^disconnect drive$/i.test(text)) { await auth.disconnect(actor); return 'I disconnected your Google Drive from Nora.'; }
    if (/^connect drive$/i.test(text)) return signIn(actor);
    if (proof && !await auth.confirm(actor, proof[1])) return 'That connection code expired or belongs to another DM. Send “connect drive” for a new link.';
    const ptr = await store.read(pending(actor,e));
    if (!ptr || ptr.expires <= Date.now() || !(Number(e.ts) > Number(ptr.ts))) return proof ? 'Your Google Drive is connected. DM me a PDF and its destination folder.' :
      cmd ? 'Please attach the PDF with its destination folder.' : null;
    if (folderLink(text)) {
      const current = await store.read(ptr.key);
      if (current?.done || !current || current.expires <= Date.now()) return null;
      if (current.ids) return 'This upload already started. Reply “retry upload” to verify it, or send a new request for a different folder.';
      // Slack can deliver an earlier destination after a correction.
      const update = await store.update(ptr.key, v => v && !v.ids && !v.done && Number(e.ts) > Number(v.targetTs || ptr.ts)
        ? { ...v, target: text, targetTs: e.ts } : null);
      if (!update.changed) return null;
    }
    return run(ptr.key, actor, e.ts);
  }
  const safe = fn => async (...args) => {
    try { return await fn(...args); }
    catch { return 'I could not reach Slack or Google to verify this Drive request. Please try again.'; }
  };
  return { intake: safe(intake), followup: safe(followup) };
}
module.exports = { slackDrive, filingEvent, destination, signedActor };
