'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const axios = require('axios');
const attestation = require('../../runtime/source-attestation');
const { auditReceipt } = require('../../integrations/drive-artifact-upload');

function words(value) {
  return String(value || '').toLowerCase().replace(/[’']/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
}

function requestedFolder(text, folders) {
  // Match the entire request. A complaint, quoted instruction, negation, or second
  // destination containing the same client name must never trigger an upload.
  const request = String(text || '').trim().replace(/^<@[A-Z0-9]+>\s*/, '')
    .match(/^(?:(?:hey\s+)?nora[, ]+)?(?:(?:can|could|would) you\s+)?(?:please\s+)?(?:add|save|upload|put|file|drop)\s+(?:this|these|the|my)(?:\s+(?:attached\s+)?(?:pdfs?|files?|attachments?|documents?))?\s+(?:in(?:to)?|to|under|on)\s+(.+?)[?.! ]*$/i);
  if (!request) return null;
  const destination = request[1];
  const link = destination.match(/^(?:<)?https:\/\/drive\.google\.com\/drive\/(?:u\/\d+\/)?folders\/([\w-]+)(?:\?[^<>|\s]*)?(?:\|[^<>]+)?(?:>)?$/i);
  const target = words(destination);
  const matches = folders.filter(folder => {
    if (link) return folder.id === link[1];
    const client = words(folder.client), name = words(folder.folder);
    if (!client || !name) return false;
    const prefixes = [client, client + 's google drive', client + ' google drive', client + ' drive', client + 's drive'];
    return prefixes.some(prefix => ['', 'under', 'under the', 'in', 'in the'].some(preposition =>
      ['', ' folder'].some(suffix => [prefix, preposition, name + suffix].filter(Boolean).join(' ') === target))
      || [name, 'the ' + name].some(label => target === label + ' folder in ' + prefix));
  });
  return matches.length === 1 ? matches[0] : null;
}

async function uploadSlackPdfs({ event, files, failed, source, folders, read, upload }) {
  if (event.channel_type !== 'im' || failed.length || !files.length || !event.files?.length ||
      !files.every(f => f.mimetype === 'application/pdf') || !Array.isArray(folders) ||
      !attestation.audit(source).complete_chain_verified || source.provider !== 'slack') return null;
  const signed = source.source_snapshot;
  const e = signed.event;
  if (e.channel_type !== 'im' || e.user !== event.user || e.channel !== event.channel || e.ts !== event.ts ||
      e.text_sha256 !== attestation.hash(event.text || '') || files.length !== e.file_ids.length ||
      files.some(f => !e.file_ids.includes(f.slack_file_id))) return null;
  const routes = folders.filter(f => f?.workspace === signed.team_id && Array.isArray(f.users) && f.users.includes(e.user)
    && /^[A-Za-z0-9_-]{10,200}$/.test(f.id));
  const folder = requestedFolder(event.text, routes);
  if (!folder) return null;
  const messages = [];
  for (const file of files) {
    try {
      const bytes = await read(file);
      if (!Buffer.isBuffer(bytes) || bytes.subarray(0, 5).toString() !== '%PDF-') throw new Error('Invalid PDF');
      const key = 'slack-pdf:' + crypto.createHash('sha256').update(JSON.stringify([signed.team_id, e.channel, e.ts, file.slack_file_id])).digest('hex');
      const name = /^[\x20-\x7e]{1,180}$/.test(file.original_name || '') ? file.original_name : file.filename;
      const result = await upload({ bytes, name, parent: folder.id, key });
      const receipt = result?.receipt;
      if (!auditReceipt(receipt).valid || receipt.idempotency_key !== key || receipt.request.sha256 !== crypto.createHash('sha256').update(bytes).digest('hex') ||
          !receipt.file.parents.includes(folder.id) || !receipt.file.webViewLink || receipt.file.mimeType !== 'application/pdf') throw new Error('Unverified receipt');
      messages.push('Saved to ' + folder.client + ' / ' + folder.folder + ': ' + receipt.file.webViewLink);
    } catch {
      messages.push('I could not verify the Drive upload for ' + file.filename + '. I still have the Slack attachment.');
    }
  }
  return messages.join('\n');
}

async function uploadFromInbox(args, directory, url, loadFolders) {
  if (!args.source || args.event.channel_type !== 'im' || !args.files.every(f => f.mimetype === 'application/pdf')) return null;
  return uploadSlackPdfs({ ...args, folders: await loadFolders(),
    read: file => fs.readFile(path.join(directory, file.inbox_id + '__' + file.filename)),
    upload: async ({ bytes, name, parent, key }) => {
      const { data } = await axios.post(url('/admin/drive/upload-artifact'), bytes, {
        headers: { Authorization: 'Bearer ' + process.env.NORA_API_KEY, 'Content-Type': 'application/octet-stream',
          'Idempotency-Key': key, 'X-Nora-Filename': name, 'X-Nora-Drive-Folder-Id': parent, 'X-Nora-Mimetype': 'application/pdf' },
        timeout: 60000, maxRedirects: 0, maxBodyLength: bytes.length });
      return data;
    }
  });
}
module.exports = { requestedFolder, uploadSlackPdfs, uploadFromInbox };
