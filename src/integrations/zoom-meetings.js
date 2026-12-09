'use strict';

const axios = require('axios');

function zoomLink(value) {
  try {
    const u = new URL(value);
    const m = /^\/j\/(\d{9,11})\/?$/.exec(u.pathname);
    if (!m || u.protocol !== 'https:' || u.port || u.username || u.password ||
      !/^(?:[a-z0-9-]+\.)*zoom\.us$/i.test(u.hostname)) return null;
    const join = new URL('/j/' + m[1], u.origin);
    if (u.searchParams.has('pwd')) join.searchParams.set('pwd', u.searchParams.get('pwd'));
    return { id: m[1], url: join.href };
  } catch { return null; }
}

function zoomMeetings({ env = process.env, http = axios, now = Date.now } = {}) {
  let token, until = 0;
  const hostPath = () => '/users/' + encodeURIComponent(env.NORA_ZOOM_HOST) + '/meetings';
  async function call(method, path, data, params) {
    if (!env.NORA_ZOOM_ACCOUNT_ID || !env.NORA_ZOOM_CLIENT_ID || !env.NORA_ZOOM_CLIENT_SECRET) {
      throw new Error('Zoom host credentials are missing.');
    }
    if (!token || now() >= until) {
      const response = await http.post('https://zoom.us/oauth/token', new URLSearchParams({
        grant_type: 'account_credentials', account_id: env.NORA_ZOOM_ACCOUNT_ID,
      }), { auth: { username: env.NORA_ZOOM_CLIENT_ID, password: env.NORA_ZOOM_CLIENT_SECRET }, timeout: 6000, maxRedirects: 0 });
      token = response.data.access_token;
      if (!token) throw new Error('Zoom did not issue a host token.');
      until = now() + Math.max(0, Number(response.data.expires_in) - 45) * 1000;
    }
    return (await http.request({ url: 'https://api.zoom.us/v2' + path, method, data, params, timeout: 8000,
      maxRedirects: 0, headers: { Authorization: 'Bearer ' + token } })).data;
  }
  function room(data) {
    const join = zoomLink(data.join_url);
    if (!join || join.id !== String(data.id)) throw new Error('Zoom did not return a participant link.');
    return { ...join, hostReady: data.settings?.join_before_host === true && data.settings?.waiting_room === false };
  }
  async function create(topic, requestKey) {
    if (!env.NORA_ZOOM_HOST) throw new Error('Zoom host credentials are missing.');
    // A scheduled meeting starting now supports join-before-host without a calendar invitation.
    const data = await call('POST', hostPath(), { type: 2, topic, agenda: 'Nora request ' + requestKey,
      start_time: new Date(now()).toISOString(), duration: Math.min(120, Math.max(5, Number(env.NORA_ZOOM_DURATION_MINUTES) || 30)),
      settings: { join_before_host: true, jbh_time: 0, waiting_room: false, use_pmi: false } });
    return room(data);
  }
  async function recover(requestKey) {
    if (!env.NORA_ZOOM_HOST) throw new Error('Zoom host credentials are missing.');
    let page;
    for (let i = 0; i < 4; i++) {
      const rows = await call('GET', hostPath(), undefined, { type: 'scheduled', page_size: 100, next_page_token: page });
      const match = rows.meetings.find(m => m.agenda === 'Nora request ' + requestKey);
      if (match) return room(await call('GET', '/meetings/' + encodeURIComponent(match.id)));
      page = rows.next_page_token;
      if (!page) break;
    }
    return null;
  }
  async function staffEmail(userId) {
    // Zoom also accepts aliases and emails at this endpoint. Only the signed participant ID
    // and an active user record from the configured organization can identify a speaker.
    if (typeof userId !== 'string' || !/^[A-Za-z0-9_-]{16,64}$/.test(userId) ||
        !env.NORA_ZOOM_ACCOUNT_ID || !env.NORA_ZOOM_CLIENT_ID || !env.NORA_ZOOM_CLIENT_SECRET) return null;
    let user;
    try { user = await call('GET', '/users/' + encodeURIComponent(userId)); }
    catch (error) {
      if (error.response?.status === 404 || error.response?.data?.code === 1001) return null;
      throw error;
    }
    return user?.id === userId && user.account_id === env.NORA_ZOOM_ACCOUNT_ID && user.status === 'active' &&
      typeof user.email === 'string' && /^[^@\s]+@limelightmarketing\.com$/i.test(user.email) ? user.email.toLowerCase() : null;
  }
  return { create, recover, staffEmail };
}
module.exports = { zoomLink, zoomMeetings };
