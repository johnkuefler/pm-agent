'use strict';

const crypto = require('node:crypto');
const axios = require('axios');
const { keyFor } = require('../runtime/collaboration-store');
const { credentialCipher } = require('../mcp/manager');

const scopeRoot = 'https://www.googleapis.com/auth/';
const scopes = ['calendar.events.owned', 'calendar.events.freebusy', 'userinfo.email'].map(s => scopeRoot + s);
const digest = email => crypto.createHash('sha256').update(email.trim().toLowerCase()).digest('hex');

function calendarAuth({ store, redirect, http = axios, env = process.env }) {
  const cipher = () => credentialCipher(env.MCP_CREDENTIALS_ENCRYPTION_KEY || env.NORA_API_KEY);
  const account = (actor, hash) => keyFor('calendaraccount', [actor, hash]);
  async function exchange(fields) {
    const { data } = await http.post('https://oauth2.googleapis.com/token', new URLSearchParams({
      ...fields, client_id: env.GOOGLE_OAUTH_CLIENT_ID, client_secret: env.GOOGLE_OAUTH_CLIENT_SECRET,
    }), { timeout: 8000, maxRedirects: 0 });
    return data;
  }
  async function start(actor, hash) {
    const state = 'staffcalendar.' + crypto.randomBytes(24).toString('hex');
    const verifier = crypto.randomBytes(32).toString('base64url');
    await store.update(keyFor('calendaroauth', state), () => ({ actor, hash, verifier, expires: Date.now() + 900000 }));
    const params = new URLSearchParams({ state, scope: scopes.join(' '), redirect_uri: redirect(),
      client_id: env.GOOGLE_OAUTH_CLIENT_ID, response_type: 'code', access_type: 'offline',
      prompt: 'select_account consent', code_challenge_method: 'S256',
      code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url') });
    return 'https://accounts.google.com/o/oauth2/v2/auth?' + params;
  }
  async function callback(req, res) {
    res.set('Cache-Control', 'no-store').set('Referrer-Policy', 'no-referrer').type('text/plain');
    try {
      const { state, code } = req.query;
      if (!/^staffcalendar\.[a-f0-9]{48}$/.test(state) || typeof code !== 'string') throw new Error();
      const key = keyFor('calendaroauth', state);
      const pending = await store.read(key);
      const claim = await store.update(key, row => row?.verifier && row.expires > Date.now() ? { expires: 1 } : null);
      if (!claim.changed) throw new Error();
      const grant = await exchange({ grant_type: 'authorization_code', code, code_verifier: pending.verifier, redirect_uri: redirect() });
      if (!grant.refresh_token || !scopes.every(s => grant.scope?.split(' ').includes(s))) throw new Error();
      const { data } = await http.get('https://www.googleapis.com/oauth2/v2/userinfo', {
        headers: { Authorization: 'Bearer ' + grant.access_token }, timeout: 5000, maxRedirects: 0 });
      if (!data.verified_email || !data.email || digest(data.email) !== pending.hash)
        return res.status(403).send('Choose the work Google account associated with your Slack profile. DM Nora “connect calendar” to try again.');
      const { actor, hash } = pending;
      await store.update(account(actor, hash), () => ({ credential: cipher().seal({ actor, hash, token: grant.refresh_token }) }));
      return res.send('Your Google Calendar is connected. Return to your private DM with Nora and ask about your schedule.');
    } catch { return res.status(400).send('Calendar connection was not completed. DM Nora “connect calendar” for a fresh sign-in link.'); }
  }
  async function token(actor, hash) {
    const key = account(actor, hash);
    const record = await store.read(key);
    if (!record?.credential) return null;
    const grant = cipher().open(record.credential);
    if (grant.actor !== actor || grant.hash !== hash) throw new Error('Calendar account mismatch');
    try { return (await exchange({ grant_type: 'refresh_token', refresh_token: grant.token })).access_token; }
    catch (err) {
      if (err.response?.data?.error !== 'invalid_grant') throw err;
      await store.update(key, v => v?.credential === record.credential ? { expires: 1 } : null);
      return null;
    }
  }
  return { start, callback, token, disconnect: (actor, hash) => store.update(account(actor, hash), () => ({ expires: 1 })) };
}
module.exports = { calendarAuth, scopes, digest };

