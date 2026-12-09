'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { requestedFolder, uploadSlackPdfs } = require('../../src/surfaces/slack/drive-pdfs');
const { verifySlackRequest } = require('../../src/runtime/source-attestation');
const { prepareArtifactRequest, createReceipt } = require('../../src/integrations/drive-artifact-upload');

const folder = { id: 'abcdef0123456789', workspace: 'T1', users: ['U1'], client: 'Lincoln Center Theater', folder: 'Website' };
const request = 'Can you add this to Lincoln Center Theater’s Google Drive? Under “website”?';
const bytes = Buffer.from('%PDF-1.7 fixture');
function fixtures() {
  const event = { type: 'message', channel_type: 'im', ts: '123.456', user: 'U1', channel: 'D1',
    text: request, files: [{ id: 'F1' }] };
  const body = { event, team_id: 'T1', event_id: 'Ev1' }, rawBody = JSON.stringify(body);
  const timestamp = String(Math.floor(Date.now() / 1000)), signingSecret = 'unit-test';
  const signature = 'v0=' + crypto.createHmac('sha256', signingSecret).update('v0:' + timestamp + ':' + rawBody).digest('hex');
  const source = verifySlackRequest({ body, rawBody, timestamp, signature, signingSecret }).attestation;
  const file = { slack_file_id: 'F1', filename: 'design.pdf', mimetype: 'application/pdf' };
  const uploads = [];
  return { event, source, files: [file], failed: [], folders: [folder], uploads,
    read: async () => bytes,
    upload: async ({ bytes, name, parent, key }) => {
      const req = prepareArtifactRequest({ bytes, filename: name, parentFolderId: parent, mimetype: 'application/pdf', idempotencyKey: key });
      uploads.push(req);
      return { receipt: createReceipt(req, { id: 'file', name, parents: [parent], mimeType: 'application/pdf',
        webViewLink: 'https://drive.google.com/file/d/file/view' }) };
    } };
}

test('a natural filing request or folder link selects one approved destination', () => {
  for (const text of [request, 'Save the PDF in Lincoln Center Theater / Website',
    'Please upload this to <https://drive.google.com/drive/folders/' + folder.id + '|Website>']) {
    assert.equal(requestedFolder(text, [folder]), folder);
  }
  for (const text of ['She cannot upload a PDF into Drive for me', 'Do not ' + request,
    'Save this in Website', request + ' or another client', 'Can you review this file?']) {
    assert.equal(requestedFolder(text, [folder]), null);
  }
  assert.equal(requestedFolder(request, [folder, { ...folder, id: 'other_id_0123' }]), null);
});

test('the signed DM submits original bytes with a repeatable key and returns only the verified link', async () => {
  const args = fixtures();
  assert.match(await uploadSlackPdfs(args), /Saved to Lincoln Center Theater \/ Website: https:/);
  await uploadSlackPdfs(args);
  assert.equal(args.uploads[0].idempotency_key, args.uploads[1].idempotency_key);
  assert.equal(args.uploads[0].request.parent_folder_id, folder.id);
  assert.equal(args.uploads[0].request.size_bytes, bytes.length);
  assert.match(await uploadSlackPdfs({ ...args, upload: async () => ({ ok: true }) }), /could not verify/);
  assert.match(await uploadSlackPdfs({ ...args, read: async () => Buffer.from('<html>') }), /could not verify/);
});

test('unverified sources, broad audiences and unrelated files cannot use the immediate upload', async () => {
  const a = fixtures();
  for (const change of [{ source: null }, { event: { ...a.event, channel_type: 'channel' } },
    { event: { ...a.event, text: 'tampered' } }, { folders: [{ ...folder, users: ['OTHER'] }] },
    { folders: [{ ...folder, workspace: 'OTHER' }] }, { files: [{ ...a.files[0], slack_file_id: 'other' }] }]) {
    assert.equal(await uploadSlackPdfs({ ...a, ...change }), null);
  }
  assert.equal(a.uploads.length, 0);
});
