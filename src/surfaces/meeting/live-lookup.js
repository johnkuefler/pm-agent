'use strict';

const { randomUUID } = require('node:crypto');
const { keyFor } = require('../../runtime/collaboration-store');
const { resolveSpokenClient, requestsDocumentRead, documentPreface, confirmsClient } = require('./spoken-clients');

function voiceLookup({ bot, store, scopeNow, answer, send, references, available, canLookup = () => true, knownBrief = () => false,
  now = Date.now, timeoutMs = 16000, logger = console, direct = false, settleMs = 1500, progressMs = 1500 }) {
  let pending, words = '', lastEnd = -1;
  let timer, fallback;
  let transcriptRevision;
  let history = [], historyRevision;
  const seen = new Set();
  function cancel() {
    stopPending();
    words = '';
    lastEnd = -1;
    transcriptRevision = undefined;
  }
  function stopPending() {
    clearTimeout(timer);
    fallback = null;
    pending?.abort();
    pending = null;
  }
  function hear(event) {
    if (event.type !== 'session.input_transcript.delta' || !event.delta?.trim()) return;
    stopPending();
    const revision = scopeNow()?.revision;
    const gap = event.start_ms - lastEnd;
    // Speech recognition may close a segment after "Look it up in Confluence."
    // Keep that source attached to the immediately following question.
    if (transcriptRevision !== revision || gap > 12000 || (gap > 1300 && !documentPreface(words))) words = '';
    else if (gap > 1300) words += ' ';
    transcriptRevision = revision;
    words = (words + event.delta).slice(-2000);
    lastEnd = event.end_ms;
    const confirmation = historyRevision === scopeNow()?.revision && history.at(-1)?.confirmClient && confirmsClient(words);
    if (direct && (requestsDocumentRead(words) || knownBrief(words) || confirmation) && available() && canLookup()) {
      const revision = scopeNow()?.revision;
      timer = setTimeout(() => {
        if (!available() || !canLookup() || scopeNow()?.revision !== revision) return;
        // A provider may acknowledge an explicit request without emitting a delegation.
        // Unsolicited commentary uses a null delegation ID on the same active media session.
        run(randomUUID(), { id: null }, true).catch(() => logger.warn?.('Meeting document read unavailable'));
      }, settleMs);
      timer.unref?.();
    }
  }
  async function delegate(event) {
    const id = event.delegation?.id;
    if (!id || event.delegation.target !== 'client' || !available() || seen.has(id)) return;
    seen.add(id);
    if (fallback) {
      fallback.id = id;
      if (pending) send({ type: 'session.thinking.append', delegation_id: id, event_id: randomUUID(), content: '' });
      return;
    }
    return run(id, { id });
  }
  async function run(id, delivery, automatic = false) {
    stopPending();
    if (automatic) fallback = delivery;
    const controller = new AbortController();
    pending = controller;
    const scope = scopeNow();
    const current = () => available() && pending === controller && scopeNow()?.revision === scope?.revision;
    const append = (type, content) => send({ type, delegation_id: delivery.id, event_id: randomUUID(), content });
    const say = text => { if (current()) append('session.commentary.append', text); };
    const question = words.trim();
    const key = keyFor('lookup', [bot, id]);
    if (!scope || !canLookup() || !question) {
      say(!scope || !canLookup() ? 'This call has no shared project records. Ask me in your Slack DM for a private lookup.'
        : 'I missed the project question. Could you repeat it?');
      return;
    }
    // The server owns the acknowledgment so quick reads can go straight to the answer.
    append('session.thinking.append', '');
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(timeoutMs)]);
    let claimed = false, submitted = false, status = 'cancelled', failure, sources = [], progressTimer;
    const work = async () => {
      const receipt = await store.update(key, r => r ? null : { status: 'started', revision: scope.revision,
        turn: id, bot, question, trigger: automatic ? 'spoken_request' : 'provider', started: now(), expires: now() + 86400000 });
      claimed = receipt.changed;
      if (claimed && signal.aborted) {
        await store.update(key, r => r?.status === 'started' ? { ...r, status } : null);
        return;
      }
      if (!claimed || signal.aborted || !current() || !canLookup()) return;
      if (historyRevision !== scope.revision) history = [];
      historyRevision = scope.revision;
      const resolved = knownBrief(question) ? {question} : resolveSpokenClient(question, scope, history.at(-1));
      progressTimer = setTimeout(() => {
        if (signal.aborted || submitted || !current() || !canLookup()) return;
        const source = /\bconfluence\b/i.test(question) ? 'Confluence' : /\bwiki\b/i.test(question) ? 'the client wiki'
          : /\bteamwork\b/i.test(question) ? 'Teamwork' : '';
        say(source ? "I'm checking " + source + '.' : "Let me check that for you.");
      }, progressMs);
      progressTimer.unref?.();
      const result = resolved.confirmClient ? { text: 'Did you mean ' + resolved.confirmClient + '?', sources: [] }
        : resolved.ambiguous ? { text: 'Which client did you mean?', sources: [] }
        : await answer({ question: resolved.question, history, scopeNow, signal, spoken: true });
      if (signal.aborted || !current() || !canLookup()) return;
      // A delayed chat receipt must never hold the spoken answer hostage.
      say([...result.text].slice(0, 850).join(''));
      submitted = true;
      status = 'submitted';
      sources = result.sources.map(s => [s.resource, s.documentId]);
      history = [...history.slice(-3), { question: resolved.question, sources,
        ...(resolved.confirmClient && { confirmClient: resolved.confirmClient, confirmedQuestion: resolved.confirmedQuestion }) }];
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
        failure = signal.aborted ? 'deadline' : 'reader';
        history = [...history.slice(-3), { question, sources: [] }];
        say('I could not verify a current update from the shared meeting sources. Please try asking again.');
      }
    } finally {
      clearTimeout(progressTimer);
      signal.removeEventListener('abort', onAbort);
      if (pending === controller) pending = null;
      controller.abort();
      logger.info?.('Meeting lookup', { bot, turn: id, status });
      if (claimed) await store.update(key, r => r?.status === 'started' ? { ...r, status, sources, failure } : null);
    }
  }
  return { hear, delegate, cancel };
}
module.exports = { voiceLookup };
