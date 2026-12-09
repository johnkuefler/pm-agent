'use strict';

const crypto = require('node:crypto');
const axios = require('axios');
const { keyFor } = require('../runtime/collaboration-store');
const { credentialCipher } = require('../mcp/manager');

const scopes = ['drive.file', 'drive.metadata.readonly'].map(s => 'https://www.googleapis.com/auth/' + s);
const digest = s => crypto.createHash('sha256').update(s).digest('base64url');
const minutes = n => Date.now() + n * 60000;
const authKey = actor => keyFor('driveaccount', actor);

function driveAuth({ store, redirect, http = axios, env = process.env }) {
  const cipher = () => credentialCipher(env.MCP_CREDENTIALS_ENCRYPTION_KEY || env.NORA_API_KEY);
  async function exchange(params) {
    return (await http.post('https://oauth2.googleapis.com/token', new URLSearchParams({ ...params,
      client_id: env.GOOGLE_OAUTH_CLIENT_ID, client_secret: env.GOOGLE_OAUTH_CLIENT_SECRET }),
    { timeout: 10000, maxRedirects: 0 })).data;
  }
  async function start(actor) {
    const state = 'drive.' + crypto.randomBytes(24).toString('hex');
    const verifier = crypto.randomBytes(32).toString('base64url');
    await store.update(keyFor('driveoauth', state), () => ({ actor, verifier, expires: minutes(15) }));
    const params = new URLSearchParams({ state, client_id: env.GOOGLE_OAUTH_CLIENT_ID, redirect_uri: redirect(),
      scope: scopes.join(' '), access_type: 'offline', prompt: 'select_account consent',
      response_type: 'code', code_challenge: digest(verifier), code_challenge_method: 'S256' });
    return 'https://accounts.google.com/o/oauth2/v2/auth?' + params;
  }
  async function callback(req, res) {
    res.set('Cache-Control', 'no-store').set('Referrer-Policy', 'no-referrer').type('text/plain');
    const { state, code } = req.query;
    if (!/^drive\.[a-f0-9]{48}$/.test(state) || typeof code !== 'string') {
      return res.status(400).send('Drive was not connected. Return to your Nora DM to try again.');
    }
    const key = keyFor('driveoauth', state);
    try {
      const initial = await store.read(key);
      const claimed = await store.update(key, v => v?.verifier && v.expires > Date.now() ? { expires: 1 } : null);
      if (!initial || !claimed.changed) return res.status(400).send('This sign-in link expired. Return to Nora and ask to connect Drive again.');
      const tokens = await exchange({ grant_type: 'authorization_code', code, code_verifier: initial.verifier, redirect_uri: redirect() });
      if (!tokens.refresh_token || !scopes.every(s => tokens.scope?.split(' ').includes(s))) {
        return res.status(403).send('Google did not grant the Drive access needed for filing. Return to Nora and connect Drive again.');
      }
      const proof = crypto.randomBytes(18).toString('hex');
      await store.update(keyFor('driveproof', proof), () => ({ actor: initial.actor, expires: minutes(10),
        credential: cipher().seal({ actor: initial.actor, token: tokens.refresh_token }) }));
      return res.send('To finish connecting your Google account, send this line in the same private Slack DM with Nora within ten minutes:\n\nconnect drive ' + proof);
    } catch { return res.status(400).send('Google sign-in could not be completed. Return to Nora and ask to connect Drive again.'); }
  }
  async function confirm(actor, proof) {
    const key = keyFor('driveproof', proof);
    const pending = await store.read(key);
    if (!pending?.credential || pending.actor !== actor || pending.expires <= Date.now()) return false;
    const consumed = await store.update(key, v => v?.credential && v.actor === actor && v.expires > Date.now() ? { expires: 1 } : null);
    if (!consumed.changed) return false;
    await store.update(authKey(actor), () => ({ credential: pending.credential }));
    return true;
  }
  async function token(actor) {
    const record = await store.read(authKey(actor));
    if (!record?.credential) return null;
    const grant = cipher().open(record.credential);
    if (grant.actor !== actor) throw new Error('Account binding mismatch');
    try { return (await exchange({ grant_type: 'refresh_token', refresh_token: grant.token })).access_token; }
    catch (err) {
      if (err.response?.data?.error !== 'invalid_grant') throw err;
      await store.update(authKey(actor), v => v?.credential === record.credential ? { expires: 1 } : null);
      return null;
    }
  }
  async function disconnect(actor) { await store.update(authKey(actor), () => ({ expires: 1 })); }
  return { start, callback, confirm, token, disconnect };
}
module.exports = { driveAuth, scopes };
