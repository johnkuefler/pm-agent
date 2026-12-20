'use strict';

const { keyFor } = require('../../runtime/collaboration-store');
const { meetingIntent } = require('./meeting-commands');
const { audit } = require('../../runtime/source-attestation');

function scopedConversations({ social, personal, policy, scope, store, answer, command, post, serialize, botId, engage, reviewFeedback, financial, taskIntake, reviews, now = Date.now }) {
  const retention = () => Math.min(90, Math.max(1, Number(process.env.NORA_HISTORY_DAYS) || 30)) * 86400000;
  // Only explicitly identified internal users may keep the unscoped legacy tool inventory.
  function legacy(cfg, origin) {
    return cfg?.workspace === origin.team && cfg.legacyStaff?.includes(origin.user)
      && (origin.direct || cfg.legacyChannels?.includes(origin.channel))
      && !Object.hasOwn(cfg.actors || {}, origin.user) && !Object.hasOwn(cfg.channels || {}, origin.channel);
  }
  // Scoped answers do not enter the general tool session. Give the same
  // router a contiguous run of same-source DM exchanges newer than that session.
  async function routingHistory(event,source,messages,last,ttl){
    if(event.thread_ts || event.channel_type!=='im')return [];
    const fallback=now()-last<ttl ? messages : [];
    const actor=require('./drive-pdfs').signedActor(event,source) || require('./connector-dm').actor(event);
    if(!actor)return fallback;
    const [team,user]=actor.split('/'),channel=event.channel;
    const origin={team,user,channel,direct:true};
    const current=scope(origin);
    if(!current)return fallback;
    const key=keyFor('conversation',[team,channel,user]);
    const [row,topic]=await Promise.all([store.read(key).catch(()=>null),
      store.read(keyFor('agencytopic',[team,channel,user])).catch(()=>null)]);
    // A topic marker lets the classifier interpret references without copying
    // any private repository details, evidence or grants into conversation history.
    if((topic?.github || topic?.route==='history') && topic.expires>now() && Number(topic.ts)<Number(event.ts) &&
      Number(topic.ts)*1000>Math.max(last||0,row?.last||0)){
      if(topic.route==='history')return [{role:'assistant',content:'We are discussing an earlier Zoom meeting. Continue with meeting history for related questions about decisions, reasons or screen shares.'}];
      return [{role:'assistant',content:'I just answered from GitHub activity for an identified repository.'}];
    }
    const prior=row?.turns?.at(-1);
    if(!prior?.sources?.length || prior.user!==user || prior.thread || !prior.ts ||
      Number(prior.ts)>=Number(event.ts) || row.last<=(last||0) || row.last<=now()-3600000 ||
      row.expires<=now() || row.revision!==current.revision || scope(origin)?.revision!==current.revision ||
      !prior.sources.every(([id])=>current.resources.includes(id)))return fallback;
    const shared=new Set(prior.sources.map(([id])=>id));
    const turns=[];
    let before=Number(event.ts);
    for(const t of row.turns.slice(-4).reverse()){
      if(t.user!==user || t.thread || !(Number(t.ts)<before) || !t.sources?.length ||
          !t.sources.every(([id])=>shared.has(id) && current.resources.includes(id)) ||
          (turns.length && !(Number(t.ts)*1000>Math.max(now()-3600000,last||0))) ||
          !t.answer || financial?.(t.question) || financial?.(t.answer))break;
      turns.unshift({role:'user',content:t.question.slice(0,450)},{role:'assistant',content:t.answer.slice(0,300)});
      before=Number(t.ts);
    }
    return turns.length?turns:fallback;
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
    const follow=decision?.route==='followup' && row?.revision===current.revision && row.knowledge && row.expires>now();
    return select(Boolean(follow || decision?.detail==='access' || ['knowledge','local_date'].includes(decision?.route) || decision?.organization || decision?.sources?.includes('wiki')));
  }
  async function inbound(body, attestation, allowOperationalHandoff = false, appraisal) {
    const cfg = policy();
    if (!cfg) return false;
    const event = body.event || {};
    const origin = { inboundTs:event.ts, team: body.team_id, user: event.user, channel: event.channel,
      direct: event.channel_type === 'im', thread: event.thread_ts || (event.channel_type === 'im' ? undefined : event.ts) };
    if (!audit(attestation).complete_chain_verified || !origin.team || !origin.user) return true;
    if (legacy(cfg, origin)) return false;
    const connector=require('./connector-dm').actor(event);
    if (event.bot_id || (event.app_id && !connector) || (event.subtype && event.subtype !== 'thread_broadcast')) return true;
    if (!['message','app_mention'].includes(event.type)) return true;
    const mention = event.type === 'app_mention';
    if (!origin.direct && event.type === 'message' && event.text?.includes('<@' + botId() + '>')) return true;
    if (!origin.direct && !mention && !event.thread_ts) {
      // The shared turn gate checks active participation and the audience. Never hand off untagged channel work.
      if (process.env.NORA_FOLLOWUPS_ENABLED==='1' && scope(origin)) await engage?.([],event.text,body,attestation);
      return true;
    }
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
      if (!mention && !origin.direct && process.env.NORA_FOLLOWUPS_ENABLED !== '1') return;
      if (!origin.direct && !mention) {
        const turns = history.turns.flatMap(t => [{ role: 'user', content: t.question }, { role: 'assistant', content: t.answer }]);
        if (!await engage(turns, text, body, attestation)) return;
        if (scopeNow()?.revision !== current.revision) return;
      }
      const id = keyFor('delivery', [origin.team, origin.channel, event.ts]);
      const claim = await store.update(id, prev => prev ? null : { status: 'processing', expires: now() + retention() });
      if (!claim.changed) return;
      const routing=require('./turn');
      const decision=routing.turn(event) || appraisal || (!origin.direct && social ?
        await routing.classify(event,attestation,social,text,{directMention:mention},(history?.turns||[]).flatMap(t=>[
          {role:'user',content:t.question},{role:'assistant',content:t.answer}])) : undefined);
      if(scopeNow()?.revision!==current.revision)return;
      if(!connector && decision?.route==='feedback' && (origin.direct || mention) && reviewFeedback) {
        await reviewFeedback(event,attestation,()=>scopeNow()?.revision===current.revision);
        await store.update(id,v=>({...v,status:'processed'}));
        return;
      }
      const intent = !connector && meetingIntent(text,false,decision);
      if (intent && (origin.direct || mention || history)) {
        const resources = [...new Set((history?.turns || []).flatMap(turn => turn.sources.map(([resource]) => resource)))];
        await command(origin, event.ts + ':' + origin.channel, { ...intent, resources });
        await store.update(id, v => ({ ...v, status: 'processed' }));
        return;
      }
      if (!connector && !decision?.organization && taskIntake && await taskIntake({ origin, scopeNow, text, decision,publish: msg => post(origin, msg) })) {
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
        result = await answer({ question: text, style:personal?.style(attestation), appraisal:decision, allowOperationalHandoff, history: history ? [history.summary, ...history.turns] : [], scopeNow,
          privateDm:origin.direct,
          organizationNote:async()=>note=await readNote?.(text,history?.turns.at(-1)),
          extraChecks: await reviews?.extraChecks(origin, text), signal: AbortSignal.timeout(40000) });
      } catch { result = { text: 'I couldn’t verify an answer from the sources available to this conversation.', sources: [] }; }
      if(note && (await readNote(text,history?.turns.at(-1)))?.version!==note.version)return;
      if (scopeNow()?.revision !== current.revision || process.env.NORA_KNOWLEDGE_ENABLED !== '1') return;
      if (result.quiet) {
        await store.update(id,prev=>({...prev,status:'processed'}));
        return;
      }
      if (allowOperationalHandoff && (result.handoff === 'teamwork' || result.handoff === 'record')) {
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
      const turns = [...(history?.turns || []), { user: origin.user, ts:event.ts, thread:origin.thread, question: text, answer: note?'':result.text.slice(0, 700),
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
  return { inbound, legacy, knowledgeTurn, routingHistory };
}
module.exports = { scopedConversations };
