'use strict';

const { keyFor } = require('../../runtime/collaboration-store');
const { meetingIntent } = require('./meeting-commands');
const { audit } = require('../../runtime/source-attestation');

function isTeamworkRecordQuestion(text) {
  const process = /\b(?:what (?:does|do) (?:our|the) (?:sop|guide|handbook|wiki)|what(?:'s| is) our (?:process|policy)|how (?:do|should) we (?:usually|normally)|what does .{0,35} say about)\b/i;
  if (process.test(text)) return false;
  // A document topic can be part of a task title. Resolve the operation first.
  return /\b(?:teamwork tasks?|tasks? (?:in|on|called|named|under)|subtasks?|tasklists?|parent (?:task|id)|task (?:hierarchy|status|structure)|(?:this|that|the) (?:intake |handoff )?task)\b/i.test(text)
    || (/\b(?:tasks?|it|this one|that one)\b/i.test(text) && /\b(?:repeat(?:s|ing)?|recurr(?:ing|ence)|daily|weekly|monthly|yearly|every (?:other |two )?(?:day|week|month|year|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|not repeat|stop repeating|stop recurring|non[- ]recurring|one[- ]off|turn off repeats?)\b/i.test(text))
    || (/\b(?:in|on|from|under) (?:the |my |our )?[\w &'-]{0,65}project\b/i.test(text)
      && /\b(?:task|under|nested|parent|progress|open|closed|done|due|assigned|comments?)\b/i.test(text))
    || (/\bteamwork\b/i.test(text) && /\b(?:check|look up|find|show|pull up|create|add|can you (?:read|write|manage))\b/i.test(text));
}

function deniesTeamworkCapability(text) {
  return /\b(?:teamwork|task manager|tasks?)\b/i.test(text)
    && /\b(?:no (?:direct )?(?:read|write) access|(?:don.t|do not) have (?:direct |live |any )?(?:(?:read|write) )?access|(?:can.t|cannot|not able to) (?:directly )?(?:create|edit|write|query|manage|restructure|read|add) (?:or |and )?(?:\w+ ){0,5}(?:tasks?|teamwork))\b/i.test(text);
}

function scopedConversations({ personal, policy, scope, store, answer, command, post, serialize, botId, engage, financial, taskIntake, reviews, now = Date.now }) {
  const retention = () => Math.min(90, Math.max(1, Number(process.env.NORA_HISTORY_DAYS) || 30)) * 86400000;
  // Only explicitly identified internal users may keep the unscoped legacy tool inventory.
  function legacy(cfg, origin) {
    return cfg?.workspace === origin.team && cfg.legacyStaff?.includes(origin.user)
      && (origin.direct || cfg.legacyChannels?.includes(origin.channel))
      && !Object.hasOwn(cfg.actors || {}, origin.user) && !Object.hasOwn(cfg.channels || {}, origin.channel);
  }
  async function knowledgeTurn(origin, event) {
    const text = (event.text || '').trim();
    if (!origin.direct || event.type !== 'message' || event.subtype || !text) return false;
    const current = scope(origin);
    if (!current) return false;
    const key = keyFor('workflow', [origin.team, origin.channel, origin.user]);
    const row = await store.read(key);
    // Record which workflow owns a follow-up before the first reply is ready.
    // Omit private text from this marker. Older deliveries cannot overwrite a newer selection.
    const eventTime = Number(event.ts) || now() / 1000;
    async function select(knowledge) {
      await store.update(key, prev => prev && prev.eventTime >= eventTime ? null : {
        knowledge, eventTime, revision: current.revision, expires: now() + 3600000 });
      return knowledge;
    }
    const decision=require('./turn').turn(event);
    if(decision){
      const follow=decision.route==='followup' && row?.revision===current.revision && row.knowledge && row.expires>now();
      return select(Boolean(follow || decision.route==='knowledge' || decision.organization));
    }
    const operational = /\b(?:put|add|drop|stick)\b.{0,60}\b(?:my|the|our|same) list\b|\b(?:create|rename|reopen|reschedule|assign|reassign)\b|\b(?:add|move|push|bump|update|finish|close|cancel|schedule|complete|mark|leave)\b.{0,35}\b(?:it|one|that|task|back|day|note|done)\b|\b(?:subtasks?|task lists?|inbox|email draft)\b/i;
    const fleetAction = /\b(?:pause|resume|run|restart|wake|dispatch|assign|reconfigure|cancel|disable|enable)\s+(?:the |our |that |an? )?(?:[\w-]+\s+){0,2}agent\b/i.test(text);
    const multipleSources = [/\bfleet\b/i,/\bteamwork\b/i,/\bwikis?\b/i,/\bconfluence\b/i].filter(re=>re.test(text)).length > 1;
    if(require('../../lib/scheduling').localDateAnswer(text)) return select(true);
    if(require('./conversation-policy').isCalendarEdit(text)) return select(false);
    if (!operational.test(text) && !fleetAction && (!isTeamworkRecordQuestion(text) || multipleSources)) {
      if (row?.knowledge && row.revision === current.revision && row.expires > now()
        && /\b(?:that|the same|that same|this) (?:page|document|guide|article)\b/i.test(text)) return select(true);
      if (/\b(?:fleet|agent runs?|confluence|wikis?|handbook|documentation|documented|agency process)\b/i.test(text)) return select(true);
      if (current.resources.some(id => {
        const vault = current.catalog[id]?.vault;
        return vault && text.toLowerCase().includes(vault.replace(/-/g, ' '));
      })) return select(true);
      if (/\b(?:how (?:do|should) (?:we|i)|how does|should (?:i|we)|are we (?:allowed|supposed)|who (?:usually|normally|owns|leads|handles)|what(?:’s|'s| is) (?:our|the) (?:process|policy)|kick[ -]?off|handoff process)\b/i.test(text)) return select(true);
      if (!/\b(?:tasks?|teamwork|calendar|due date|deadline|priority|assignee)\b/i.test(text)
        && row?.revision === current.revision && row.knowledge && row.expires > now()
        && (/\?|^(?:why|who|what|how|when|where|which|and|the (?:first|second|last) one|tell me more|explain|compare|summarize|cite|show me)\b/i.test(text)
          || /^(?:yes|yep|no|please do)[.! ]*$/i.test(text))) return select(true);
    }
    return select(false);
  }
  async function inbound(body, attestation, allowOperationalHandoff = false, appraisal) {
    const cfg = policy();
    if (!cfg) return false;
    const event = body.event || {};
    const origin = { inboundTs:event.ts, team: body.team_id, user: event.user, channel: event.channel,
      direct: event.channel_type === 'im', thread: event.thread_ts || (event.channel_type === 'im' ? undefined : event.ts) };
    if (!audit(attestation).complete_chain_verified || !origin.team || !origin.user) return true;
    if (legacy(cfg, origin)) return false;
    if (event.bot_id || event.app_id || (event.subtype && event.subtype !== 'thread_broadcast')) return true;
    if (!['message','app_mention'].includes(event.type)) return true;
    const mention = event.type === 'app_mention';
    if (!origin.direct && event.type === 'message' && event.text?.includes('<@' + botId() + '>')) return true;
    if (!origin.direct && !mention && !event.thread_ts) return true;
    const scopeNow = () => scope(origin);
    if (!scopeNow()) {
      if (mention || origin.direct) await post(origin, 'I don’t have a knowledge binding for this conversation.');
      return true;
    }
    const key = keyFor('conversation', [origin.team, origin.channel, origin.direct ? origin.user : origin.thread]);
    const disposition = await serialize(key, async () => {
      const current = scopeNow();
      if (!current) return;
      const stored = await store.read(key);
      const history = stored?.revision === current.revision && stored.expires > now() ? stored : null;
      const text = (event.text || '').replace('<@' + botId() + '>', '').trim().slice(0, 5000);
      if (!text || (!origin.direct && !mention && (!history || /^<@[A-Z0-9]+>/.test(text)))) return;
      const explicitQuestion = /\?|\b(?:who|why|when|where|how|what)\b/i.test(text);
      if (!mention && !origin.direct && (!process.env.NORA_FOLLOWUPS_ENABLED || process.env.NORA_FOLLOWUPS_ENABLED !== '1'
        || (now() - history.last > 3600000 && !explicitQuestion))) return;
      if (!origin.direct && !mention && !meetingIntent(text)) {
        const turns = history.turns.flatMap(t => [{ role: 'user', content: t.question }, { role: 'assistant', content: t.answer }]);
        if (!await engage(turns, text, body, attestation)) return;
        if (scopeNow()?.revision !== current.revision) return;
      }
      const id = keyFor('delivery', [origin.team, origin.channel, event.ts]);
      const claim = await store.update(id, prev => prev ? null : { status: 'processing', expires: now() + retention() });
      if (!claim.changed) return;
      const decision=require('./turn').turn(event);
      const intent = meetingIntent(text,false,decision);
      if (intent && (origin.direct || mention || history)) {
        const resources = [...new Set((history?.turns || []).flatMap(turn => turn.sources.map(([resource]) => resource)))];
        await command(origin, event.ts + ':' + origin.channel, { ...intent, resources });
        await store.update(id, v => ({ ...v, status: 'processed' }));
        return;
      }
      if (!appraisal?.organization && taskIntake && await taskIntake({ origin, scopeNow, text, decision,publish: msg => post(origin, msg) })) {
        await store.update(key, r => ({ ...(r?.revision === current.revision ? r : { turns: [], summary: '' }), revision: current.revision, last: now(), expires: now() + retention() }));
        await store.update(id, v => ({ ...v, status: 'processed' }));
        return;
      }
      if (process.env.NORA_KNOWLEDGE_ENABLED !== '1') {
        await post(origin, 'Live knowledge is currently turned off for this conversation.');
        return;
      }
      let result;
      const readNote=financial && require('../../runtime/brain/organization-context').privateContext({
        origin,policy,store,revision:current.revision,financial,now});
      let note;
      try {
        result = await answer({ question: text, style:personal?.style(attestation), appraisal, allowOperationalHandoff, history: history ? [history.summary, ...history.turns] : [], scopeNow,
          organizationNote:async()=>note=await readNote?.(text,history?.turns.at(-1)),
          extraChecks: await reviews?.extraChecks(origin, text), signal: AbortSignal.timeout(40000) });
      } catch { result = { text: 'I couldn’t verify an answer from the sources available to this conversation.', sources: [] }; }
      if(note && (await readNote(text,history?.turns.at(-1)))?.version!==note.version)return;
      if (scopeNow()?.revision !== current.revision || process.env.NORA_KNOWLEDGE_ENABLED !== '1') return;
      if (result.quiet) {
        await store.update(id,prev=>({...prev,status:'processed'}));
        return;
      }
      if (allowOperationalHandoff && (result.handoff === 'teamwork' || result.handoff === 'record' || deniesTeamworkCapability(result.text))) {
        const workflow = keyFor('workflow', [origin.team, origin.channel, origin.user]);
        await store.update(workflow, prev => prev?.eventTime === Number(event.ts) ? { ...prev, knowledge: false } : null);
        await store.update(id, prev => ({ ...prev, status: result.handoff==='record' ? 'routed_to_private_draft' : 'routed_to_teamwork' }));
        return 'handoff';
      }
      const refs = result.sources.map(s => '<' + s.url + '|' + String(s.title).replace(/[<>|&]/g, ' ').slice(0, 180) + '>');
      const delivered = await post(origin, [result.text, refs.join(' · ')].filter(Boolean).join('\n'),
        {sourceMismatch:result.sourceMismatch,revision:current.revision && JSON.stringify([current.revision,note?.version])});
      if (!delivered?.ok) throw new Error('Slack delivery was not confirmed.');
      if (appraisal?.organization) {
        const workflow=keyFor('workflow',[origin.team,origin.channel,origin.user]);
        await store.update(workflow,prev=>prev?.eventTime===Number(event.ts) ? {...prev,knowledge:true} : null);
      }
      if (result.sources.length) await reviews?.remember(origin, delivered, text, 'knowledge', current.revision);
      const turns = [...(history?.turns || []), { user: origin.user, question: text, answer: note?'':result.text.slice(0, 700),
        ...(result.organization && {organization:true,at:now()}),
        sources: result.sources.map(s => [s.resource, s.documentId]) }];
      const overflow = turns.length > 6 ? turns[turns.length - 7] : null;
      const summary = overflow ? ((history?.summary || '') + '\n' + overflow.question.slice(0, 140) + ' ' + overflow.answer.slice(0, 220)).slice(-1500) : history?.summary || '';
      await store.update(key, prev => {
        const concurrent = prev && prev.revision === current.revision && prev.version !== history?.version;
        const merged = concurrent ? [...prev.turns, turns.at(-1)] : turns;
        const compact = concurrent ? prev.summary || '' : summary;
        return { revision: current.revision, turns: merged.slice(-6), summary: compact,
          last: now(), expires: now() + retention(), previousVersion: prev?.version || 0 };
      });
      await store.update(id, prev => ({ ...prev, status: 'delivered', receipt: delivered?.ts || null }));
    });
    return disposition !== 'handoff';
  }
  return { inbound, legacy, knowledgeTurn };
}
module.exports = { scopedConversations, isTeamworkRecordQuestion, deniesTeamworkCapability };
