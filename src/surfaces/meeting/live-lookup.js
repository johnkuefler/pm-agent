'use strict';

const { randomUUID } = require('node:crypto');
const { keyFor } = require('../../runtime/collaboration-store');

function voiceLookup({ bot, store, scopeNow, answer, send, references, available, canLookup = () => true,
  now = Date.now, timeoutMs = 16000, logger = console }) {
  let pending, words = '', lastEnd = -1;
  let history = [], historyRevision;
  const seen = new Set();
  function cancel() {
    pending?.abort();
    pending = null;
  }
  function hear(event) {
    if (event.type !== 'session.input_transcript.delta' || !event.delta?.trim()) return;
    cancel();
    if (event.start_ms - lastEnd > 1300) words = '';
    words = (words + event.delta).slice(-2000);
    lastEnd = event.end_ms;
  }
  async function delegate(event) {
    const id = event.delegation?.id;
    if (!id || event.delegation.target !== 'client' || !available() || seen.has(id)) return;
    seen.add(id);
    cancel();
    const controller = new AbortController();
    pending = controller;
    const scope = scopeNow();
    const current = () => available() && pending === controller && scopeNow()?.revision === scope?.revision;
    const append = (type, content) => send({ type, delegation_id: id, event_id: randomUUID(), content });
    const say = text => { if (current()) append('session.commentary.append', text); };
    const question = words.trim();
    const key = keyFor('lookup', [bot, id]);
    if (!scope || !canLookup() || !question) {
      say(!scope || !canLookup() ? 'This call has no shared project records. Ask me in your Slack DM for a private lookup.'
        : 'I missed the project question. Could you repeat it?');
      return;
    }
    // Silence the provider's automatic promise before any database or network round trip.
    append('session.thinking.append', '');
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(timeoutMs)]);
    let claimed = false, submitted = false, status = 'cancelled', sources = [];
    const work = async () => {
      const receipt = await store.update(key, r => r ? null : { status: 'started', revision: scope.revision,
        turn: id, bot, question, started: now(), expires: now() + 86400000 });
      claimed = receipt.changed;
      if (claimed && signal.aborted) {
        await store.update(key, r => r?.status === 'started' ? { ...r, status } : null);
        return;
      }
      if (!claimed || signal.aborted || !current() || !canLookup()) return;
      if (historyRevision !== scope.revision) history = [];
      historyRevision = scope.revision;
      const result = await answer({ question, history, scopeNow, signal, spoken: true });
      if (signal.aborted || !current() || !canLookup()) return;
      // A delayed chat receipt must never hold the spoken answer hostage.
      say([...result.text].slice(0, 850).join(''));
      submitted = true;
      status = 'submitted';
      sources = result.sources.map(s => [s.resource, s.documentId]);
      history = [...history.slice(-3), { question, sources }];
      if (result.sources.length) await references(result.sources, () => !signal.aborted && current() && canLookup());
    };
    let onAbort;
    try {
      await Promise.race([work(), new Promise((_, reject) => {
        onAbort = () => reject(signal.reason);
        signal.addEventListener('abort', onAbort, { once: true });
      })]);
    } catch {
      if (!submitted && current()) {
        status = 'unavailable';
        say('I could not verify a current update from the shared meeting sources. Please try asking again.');
      }
    } finally {
      signal.removeEventListener('abort', onAbort);
      if (pending === controller) pending = null;
      controller.abort();
      logger.info?.('Meeting lookup', { bot, turn: id, status });
      if (claimed) await store.update(key, r => r?.status === 'started' ? { ...r, status, sources } : null);
    }
  }
  return { hear, delegate, cancel };
}
module.exports = { voiceLookup };
