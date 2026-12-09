'use strict';

const crypto = require('node:crypto');
const axios = require('axios');

const API = 'https://www.googleapis.com/drive/v3/';
const FOLDER = 'application/vnd.google-apps.folder';
const fields = 'id,name,mimeType,trashed,parents,webViewLink,md5Checksum,size,capabilities(canAddChildren)';
const esc = s => s.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
class DriveRequestError extends Error {}

function folderLink(text) {
  const match = String(text).trim().match(/^<?(https:\/\/drive\.google\.com\/[^<>|\s]+)(?:\|[^<>]*)?>?[.!?]?$/i);
  if (!match) return null;
  const url = new URL(match[1]);
  const id = url.pathname.match(/^\/drive\/(?:u\/\d+\/)?folders\/([\w-]+)\/?$/)?.[1] ||
    (url.pathname === '/open' && url.searchParams.get('id'));
  if (!id || !/^[\w-]+$/.test(id)) return null;
  const key = url.searchParams.get('resourcekey');
  return { id, resourceKey: key && /^[\w-]+$/.test(key) ? key : null };
}

function requesterDrive(token, http = axios) {
  const headers = { Authorization: 'Bearer ' + token };
  function withKey(folder) {
    return folder?.resourceKey ? { ...headers, 'X-Goog-Drive-Resource-Keys': folder.id + '/' + folder.resourceKey } : headers;
  }
  async function get(path, params, folder) {
    return (await http.get(API + path, { headers: withKey(folder), params, timeout: 10000, maxRedirects: 0 })).data;
  }
  async function findFolder(destination, hints = []) {
    let selected = folderLink(destination);
    if (!selected) {
      const clean = destination.replace(/[“”"]/g, '').replace(/[?.!]+$/g, '').trim();
      if (/^(?:my (?:google )?drive|my drive root|root)$/i.test(clean)) selected = { id: 'root' };
      else {
        const natural = clean.match(/^(.+?)(?:['’]s)?\s+(?:Google\s+)?Drive[?.!, ]+\s*(?:under|in)\s+(.+)$/i);
        const parts = natural ? [natural[1], ...natural[2].split('/')] : clean.split('/');
        const names = parts.map(s => s.replace(/^(?:the )/i, '').replace(/ folder$/i, '').trim());
        if (names.some(n => !n || n.length > 180) || names.length > 10 || /https?:|[<>]/i.test(clean)) return null;
        let parent;
        const matches = hints.filter(h => names.length === 2 && h.client?.toLowerCase() === names[0].toLowerCase()
          && h.folder?.toLowerCase() === names[1].toLowerCase());
        if (matches.length === 1) {
          // A known path supplies only an ID. The user's live capability check below still decides.
          parent = matches[0].id; names.length = 0;
        } else if (names.length > 1 && /^my (google )?drive$/i.test(names[0])) {
          parent = 'root'; names.shift();
        }
        for (const name of names) {
          const result = await get('files', { q: "trashed = false and mimeType = '" + FOLDER + "' and name = '" + esc(name) + "'" +
            (parent ? " and '" + esc(parent) + "' in parents" : ''), pageSize: 2, fields: 'incompleteSearch,nextPageToken,files(id,name)',
            includeItemsFromAllDrives: true, supportsAllDrives: true });
          if (result.incompleteSearch || result.nextPageToken || result.files.length !== 1) return null;
          parent = result.files[0].id;
        }
        selected = { id: parent };
      }
    }
    const folder = await get('files/' + encodeURIComponent(selected.id), { supportsAllDrives: true, fields }, selected);
    if (folder.trashed || folder.mimeType !== FOLDER || folder.capabilities?.canAddChildren !== true) {
      throw new DriveRequestError('Your Google account cannot add files to that folder. Send a different Drive folder link to use this PDF.');
    }
    return { ...selected, id: folder.id, name: folder.name };
  }
  async function generateIds(count) {
    return (await get('files/generateIds', { count, space: 'drive' })).ids;
  }
  async function upload(folder, id, file, bytes) {
    if (bytes.subarray(0, 5).toString() !== '%PDF-') throw new DriveRequestError('The attachment did not contain a PDF.');
    const boundary = 'nora' + crypto.randomBytes(18).toString('hex');
    const metadata = { id, name: file.original_name || file.filename, parents: [folder.id], mimeType: 'application/pdf' };
    const body = Buffer.concat([Buffer.from('--' + boundary + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n' +
      JSON.stringify(metadata) + '\r\n--' + boundary + '\r\nContent-Type: application/pdf\r\n\r\n'), bytes, Buffer.from('\r\n--' + boundary + '--')]);
    try {
      await http.post('https://www.googleapis.com/upload/drive/v3/files', body, {
        params: { uploadType: 'multipart', supportsAllDrives: true, fields: 'id' },
        headers: { ...withKey(folder), 'Content-Type': 'multipart/related; boundary=' + boundary },
        timeout: 30000, maxRedirects: 0, maxBodyLength: body.length });
    } catch (error) { if (error.response?.status !== 409) throw error; }
    const saved = await get('files/' + encodeURIComponent(id), { supportsAllDrives: true, fields }, folder);
    if (saved.id !== id || saved.trashed || saved.mimeType !== metadata.mimeType || !saved.parents?.includes(folder.id) ||
        saved.md5Checksum !== crypto.createHash('md5').update(bytes).digest('hex') || !saved.webViewLink) {
      throw new DriveRequestError('I could not verify the uploaded PDF. Reply “retry upload” to check it again.');
    }
    return saved.webViewLink;
  }
  return { findFolder, generateIds, upload };
}
module.exports = { requesterDrive, folderLink, DriveRequestError };
