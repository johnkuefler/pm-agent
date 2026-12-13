'use strict';

const { randomUUID } = require('node:crypto');
const { keyFor } = require('../../runtime/collaboration-store');
const { resolveSpokenClient, requestsDocumentRead, documentPreface, confirmsClient } = require('./spoken-clients');

function voiceLookup({ bot, store, scopeNow, answer, discussion, recap, send, references, available, canLookup = () => true, knownBrief = () => false,
  now = Date.now, timeoutMs = 16000, logger = console, direct = false, settleMs = 1500, progressMs = 1500, onSubmitted, appraisal }) {
  let pending, words = '', lastEnd = -1;
  let timer, fallback, started=false, received=0;
  let transcriptRevision;
  let history = [], historyRevision;
  const seen = new Set();
  const aboutCall = q => Boolean(discussion && recap && require('./discussion-answer').asksDiscussion(q,
    historyRevision === scopeNow()?.revision && history.at(-1)?.discussion === true));
  const localDate = q => require('../../lib/scheduling').localDateAnswer(q);
  const briefRequest=q=>knownBrief(q,historyRevision===scopeNow()?.revision && history.at(-1)?.briefTurn);
  function needsTopic(q) {
    const previous = historyRevision === scopeNow()?.revision ? history.at(-1) : undefined;
    if (!previous?.roundup && (previous?.sources.length || previous?.discussion)) return false;
    const text = q.trim().toLowerCase().replace(/’/g, "'").replace(/[?!.]+$/, '').trim()
      .replace(/^(?:(?:hey|nora|well|so|okay|i was just wondering|i'm just wondering|just wondering)[\s,!:.]+)+/, '');
    return /^(?:what(?:'s| is| has been) (?:going on|happening|new)(?: (?:at limelight|at the agency|around the agency))?(?: (?:recently|lately|today|right now|these days))?|what updates (?:are there|do you have)|any (?:agency )?(?:news|updates)(?: lately| today)?)$/.test(text)
      || Boolean(previous?.needsTopic && /\b(?:what else|which project|what (?:big )?project|for who[m]?)$/.test(text));
  }
  function roundupTurn(q) {
    const scope = scopeNow();
    if (!canLookup() || !scope?.resources?.some(id => ['teamwork','fleet'].includes(scope.catalog?.[id]?.type))) return false;
    if (needsTopic(q)) return true;
    const previous = historyRevision === scope.revision && history.at(-1);
    const follow = q.trim().replace(/’/g,"'").replace(/^(?:(?:okay|ok|well|and|so|then)[,\s]+)*/i,'');
    return previous?.roundup && /^(?:what else|what(?:'s| is) (?:next|holding (?:that|it) up)|what about (?:that|the)|which (?:one|of|is)|who(?:'s| is| owns| handles| was)|when(?:'s| is| was)|why|where did (?:that|you)|tell me more|what(?:'s| is) (?:the |that )?(?:deadline|due|status|source)|is (?:that|it)|how (?:do (?:you|we) know|about))\b/i.test(follow)
      && !/\b(?:wiki|confluence|calendar|this (?:meeting|call))\b/i.test(follow);
  }
  function cancel() {
    stopPending();
    started=false;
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
    started=false;
    received=now();
    lastEnd = event.end_ms;
    const confirmation = historyRevision === scopeNow()?.revision && history.at(-1)?.confirmClient && confirmsClient(words);
    const local = aboutCall(words) || localDate(words) || (direct && (needsTopic(words) || roundupTurn(words)));
    if (local || (direct && (requestsDocumentRead(words) || briefRequest(words) || confirmation) && canLookup())) schedule(local);
  }
  // A provider acknowledgment need not include a delegation. Reuse the acoustic turn
  // assessment without holding the floor or starting a second lookup for the same speech.
  function classified(decision) {
    if(!direct || !words || started || !available() || decision!==appraisal?.())return;
    if(['close','pause','listen','celebrate','chat'].includes(decision.move)){
      clearTimeout(timer);
      return;
    }
    const prior=historyRevision===transcriptRevision && history.at(-1);
    if(['brief','history','knowledge','roundup','this_meeting'].includes(decision.route) ||
      (decision.route==='followup' && (prior?.roundup||prior?.discussion||prior?.briefTurn)))schedule(decision.route==='this_meeting');
  }
  function schedule(local){
    if(!available())return;
    const revision=transcriptRevision;
    clearTimeout(timer);
    timer=setTimeout(()=>{
      if(started||!available()||(!local&&!canLookup())||scopeNow()?.revision!==revision)return;
      run(randomUUID(), {id:null}, true).catch(()=>logger.warn?.('Meeting document read unavailable'));
    },Math.max(0,settleMs-(now()-received)));
    timer.unref?.();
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
    started=true;
    if (automatic) fallback = delivery;
    const controller = new AbortController();
    pending = controller;
    const scope = scopeNow();
    const current = () => available() && pending === controller && scopeNow()?.revision === scope?.revision;
    const append = (type, content) => send({ type, delegation_id: delivery.id, event_id: randomUUID(), content });
    const say = text => { if (current()) append('session.commentary.append', text); };
    const question = words.trim();
    const decision=appraisal?.(), route=decision?.route;
    const prior=historyRevision===scope?.revision && history.at(-1);
    const isDiscussion = discussion && recap && (route==='this_meeting' ||
      (route==='followup' && prior?.discussion) || aboutCall(question));
    const dateAnswer = localDate(question);
    const roundup = !isDiscussion && !dateAnswer && ((route==='roundup'||(route==='followup'&&prior?.roundup))
      ? canLookup() && scope?.resources?.some(id=>['teamwork','fleet'].includes(scope.catalog?.[id]?.type))
      : roundupTurn(question));
    const clarifyTopic = !roundup && !isDiscussion && !dateAnswer && needsTopic(question);
    const allowed = () => Boolean(scopeNow() && (isDiscussion || dateAnswer || clarifyTopic || canLookup()));
    const key = keyFor('lookup', [bot, id]);
    if (!allowed() || !question) {
      say(!scope || !canLookup() ? 'This call has no shared project records. Ask me in your Slack DM for a private lookup.'
        : 'I missed the project question. Could you repeat it?');
      return;
    }
    // The server owns the acknowledgment so quick reads can go straight to the answer.
    append('session.thinking.append', '');
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(timeoutMs)]);
    let claimed = false, submitted = false, status = 'cancelled', failure, sources = [], progressTimer, submittedAt;
    const work = async () => {
      const receipt = await store.update(key, r => r ? null : { status: 'started', revision: scope.revision,
        turn: id, bot, question, trigger: automatic ? 'spoken_request' : 'provider', started: now(), expires: now() + 86400000 });
      claimed = receipt.changed;
      if (claimed && signal.aborted) {
        await store.update(key, r => r?.status === 'started' ? { ...r, status } : null);
        return;
      }
      if (!claimed || signal.aborted || !current() || !allowed()) return;
      if (historyRevision !== scope.revision) history = [];
      historyRevision = scope.revision;
      const organization=['agency','onboard'].includes(decision?.move) && !roundup;
      const resolved = isDiscussion || dateAnswer || organization || briefRequest(question) ? {question} : resolveSpokenClient(question, scope, history.at(-1));
      progressTimer = setTimeout(() => {
        if (signal.aborted || submitted || !current() || !canLookup()) return;
        const source = /\bconfluence\b/i.test(question) ? 'Confluence' : /\bwiki\b/i.test(question) ? 'the client wiki'
          : /\bteamwork\b/i.test(question) ? 'Teamwork' : '';
        say(source ? "I'm checking " + source + '.' : "Let me check that for you.");
      }, progressMs);
      progressTimer.unref?.();
      const result = isDiscussion ? await recap(question, discussion(), history, signal)
        : dateAnswer ? {text:dateAnswer,sources:[]}
        : clarifyTopic ? {text:'Is there a client, project, or topic you want an update on?',sources:[]}
        : resolved.confirmClient ? { text: 'Did you mean ' + resolved.confirmClient + '?', sources: [] }
        : resolved.ambiguous ? { text: 'Which client did you mean?', sources: [] }
        : await answer({ question: resolved.question, history, scopeNow, signal, spoken: true, roundup,route,
          ...(organization && {appraisal:require('../../runtime/brain/social/policy').plan(decision)}) });
      if (signal.aborted || !current() || !allowed()) return;
      // A delayed chat receipt must never hold the spoken answer hostage.
      if (isDiscussion) append('session.thinking.append',
        'The following is the completed answer about the ongoing call. Deliver it once and finish the turn. The requester asked about the participants, not about your own speech. Do not add commentary about your mute history or transcript access.');
      if (result.briefTurn) append('session.thinking.append',
        'The following is the complete audience-checked client answer. Speak its facts once. Preserve the recorded task status and due date. Never add an urgency judgment or turn a task date into a release prediction. A task due today is due today. Stop after the answer. Do not add disclaimers.');
      if (dateAnswer) append('session.thinking.append','Verified server clock: '+dateAnswer+' Read the weekday and date exactly.');
      const spoken=[...result.text].slice(0,850).join('');
      say(spoken);
      submitted = true;
      status = 'submitted';
      submittedAt = now();
      onSubmitted?.(spoken,result.sourceMismatch);
      sources = result.sources.map(s => [s.resource, s.documentId]);
      history = [...history.slice(-3), { question: resolved.question, sources, discussion:isDiscussion,
        ...(result.organization && {organization:true}),
        needsTopic: clarifyTopic, briefTurn:result.briefTurn,
        ...(roundup && sources.length && {roundup:true, answer:result.text.slice(0,850)}),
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
      if (claimed) await store.update(key, r => r?.status === 'started' ? { ...r, status, sources, failure, submittedAt } : null);
    }
  }
  return { hear, delegate, cancel, classified };
}
module.exports = { voiceLookup };
