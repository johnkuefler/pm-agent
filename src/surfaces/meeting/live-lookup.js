'use strict';

const { randomUUID } = require('node:crypto');
const { keyFor } = require('../../runtime/collaboration-store');

function voiceLookup({ bot, store, scopeNow, answer, send, references, available, now = Date.now }) {
  let pending, words = '', lastEnd = -1;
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
    if (!id || event.delegation.target !== 'client' || !available()) return;
    const key = keyFor('lookup', [bot, id]);
    const question = words.trim();
    const scope = scopeNow();
    if (!scope || !question) return;
    const claim = await store.update(key, r => r ? null : { status: 'started', revision: scope.revision,
      turn: id, bot, question, started: now(), expires: now() + 86400000 });
    if (!claim.changed) return;
    if (words.trim() !== question || !available() || scopeNow()?.revision !== scope.revision) {
      await store.update(key, r => ({ ...r, status: 'cancelled' })); return;
    }
    const controller = new AbortController();
    pending?.abort();
    pending = controller;
    const active = () => available() && pending === controller && !controller.signal.aborted && scopeNow()?.revision === scope.revision;
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(16000)]);
    function append(type, content) {
      if (active()) send({ type, delegation_id: id, event_id: randomUUID(), content });
    }
    try {
      append('session.thinking.append', '');
      const result = await answer({ question, scopeNow, signal });
      if (!active()) return;
      const location = result.sources.length ? await references(result.sources, active) : '';
      if (!active()) return;
      append('session.commentary.append', [...result.text].slice(0, 250).join('') + (location ? ' ' + location : ''));
      await store.update(key, r => ({ ...r, status: 'submitted', sources: result.sources.map(s => [s.resource,s.documentId]) }));
    } catch {
      append('session.commentary.append', 'I could not verify that from the shared meeting sources.');
    } finally {
      await store.update(key, r => r.status === 'started' ? { ...r, status: active() ? 'unavailable' : 'cancelled' } : null);
      if (pending === controller) pending = null;
    }
  }
  return { hear, delegate, cancel };
}
module.exports = { voiceLookup };
