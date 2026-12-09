'use strict';

const { randomUUID, createHash } = require('node:crypto');
const { meetingMessage } = require('./meeting-commands');

function meetingStatus({ store, serialize, permitted, slack, statusReceipt, now = Date.now }) {
  return async function notify(key) {
    await serialize('notify:' + key, async () => {
      const m = await store.read(key);
      if (!m || m.origin.calendar || !permitted(m.origin)) return;
      const payload = { channel: m.origin.channel, ...meetingMessage(key, m) };
      const digest = createHash('sha256').update(JSON.stringify(payload)).digest('hex');
      if (m.messageDigest === digest) return;
      const claim = await store.update(key, r => r.publishUntil > now() ? null : {
        ...r, publishUntil: now() + 20000, clientMsgId: r.clientMsgId || randomUUID()
      });
      if (!claim.changed) return;
      const { clientMsgId } = claim.value;
      let ts = m.messageTs;
      try {
        if (!ts && m.clientMsgId) {
          const method = m.origin.thread ? 'conversations.replies' : 'conversations.history';
          const page = await slack(method, { channel: m.origin.channel, oldest: String(m.created / 1000 - 1),
            ...(m.origin.thread ? { ts: m.origin.thread } : {}), limit: 100 }, 'get').catch(() => null);
          ts = page?.messages?.find(message => message.client_msg_id === clientMsgId)?.ts;
        }
        if (!permitted(m.origin)) return;
        if (ts) await slack('chat.update', { ...payload, ts });
        else {
          const receipt = await slack('chat.postMessage', { ...payload, thread_ts: m.origin.thread, client_msg_id: clientMsgId });
          ts = receipt.ts;
        }
        if (!ts) throw new Error('Slack did not acknowledge the status message.');
        await store.update(key, r => ({ ...r, messageTs: ts, messageDigest: digest, publishUntil: 0 }));
        await statusReceipt?.(m.origin, ts);
      } catch {
        // Keep the same client message ID across an unknown delivery outcome and on restart.
        // The reconciliation loop retries after the lease, including for terminal meeting states.
      }
    });
  };
}
module.exports = { meetingStatus };
