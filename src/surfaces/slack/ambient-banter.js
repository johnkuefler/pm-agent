'use strict';

const axios = require('axios');
const { fetchSlackChannelHistory, fetchSlackThread, postSlackMessageReceipt, trySlackReaction, internalChannel } = require('./web-api');
const { detectClaims } = require('../../runtime/execution-claim-guard');
const { availableBanterGifs } = require('./banter-gifs');

const {channelPolicy,socialReply}=require('../../runtime/brain/social/participation');
const {enabled:socialEnabled}=require('../../runtime/brain/social/policy');
const MINUTE = 60000;
const CONTEXT_MS = 30 * MINUTE;
const UNPROMPTED_COOLDOWN_MS = 120 * MINUTE;
function centralDay(now) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago',
    year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(now));
}

function eligibleEvent(event, botId, now) {
  const age = now - Number(event?.ts) * 1000;
  const text = String(event?.text || '').trim();
  return event?.type === 'message' && /^[CG][A-Z0-9]+$/.test(event.channel)
    && ['channel','group'].includes(event.channel_type) && Boolean(event.user) && event.user !== botId
    && !event.bot_id && !event.app_id && !event.edited && !event.subtype && !event.files?.length
    && Number.isFinite(age) && age >= -5000 && age <= 5 * MINUTE
    && text.length > 0 && text.length <= 1500
    && !/<@|<!|https?:\/\//i.test(text);
}

function currentState(saved, now) {
  const state = { ...saved };
  if (state.day !== centralDay(now)) {
    state.day = centralDay(now);
    state.unprompted_count = 0;
    state.total_count = 0;
    state.evaluations = 0;
  }
  return state;
}

function replyAllowed(state, { now, addressed, conversation }) {
  if ((state.total_count || 0) >= 8 || now - (state.last_send_at || 0) < 30000) return false;
  if (!addressed && ((state.unprompted_count || 0) >= 2
    || now - (state.last_unprompted_at || 0) < UNPROMPTED_COOLDOWN_MS)) return false;
  return state.conversation !== conversation
    || now - (state.last_send_at || 0) >= CONTEXT_MS || (state.streak || 0) < 2;
}

async function draftBanter(packet, { post = axios.post, capabilities } = {}) {
  // No tools, persona memory, linked documents, or operational session history enter this call.
  const response = await post('https://api.anthropic.com/v1/messages', {
    ...require('../../runtime/models').claude('conversation'), max_tokens: 200, system: channelPolicy(capabilities),
    messages: [{ role: 'user', content: JSON.stringify(packet) }],
  }, { headers: { 'x-api-key': process.env.ANTHROPIC_API_KEY,
    'anthropic-version': '2023-06-01', 'Content-Type': 'application/json' }, timeout: 10000 });
  if (response.data?.stop_reason !== 'end_turn') return null;
  const text = (response.data.content || []).filter(block => block.type === 'text').map(block => block.text).join('');
  try { return JSON.parse(text); } catch { return null; }
}

// A valid model response can still contain a closing delimiter inside the prose.
// Keep matched braces, quoted examples and code intact. Only clean Nora's own lines.
function socialLine(value) {
  const text = String(value || '').trim();
  const tail = /[.!?…][ \t]*(}+)$/.exec(text);
  if (!tail) return text;
  const prefix = text.slice(0, tail.index).replace(/`[^`]*`/g, '');
  if (prefix.includes('`')) return text;
  let depth = 0;
  for (const ch of prefix) {
    if (ch === '{') depth++;
    if (ch === '}' && depth) depth--;
  }
  const extra = tail[1].length - depth;
  return extra > 0 ? text.slice(0, -extra).trimEnd() : text;
}

function safeReply(reply, financialContent) {
  if (typeof reply !== 'string') return null;
  const text = socialLine(reply);
  if (!text || text.length > 350 || /[\r\n\u2014]|<|>|https?:\/\/|@(here|channel|everyone)\b/i.test(text)
    || financialContent(text) || detectClaims(text).length) return null;
  return text;
}

function createAmbientBanter({ capabilities, expression, participation, loadMarkers, mutateMarkers, financialContent,
  audience=internalChannel, react=trySlackReaction, auditLog,
  readChannel = fetchSlackChannelHistory, readThread = fetchSlackThread,
  draft = draftBanter, send = postSlackMessageReceipt, clock = Date.now, random = Math.random,
  enabled = () => process.env.NORA_PM_TEAM_BANTER_ENABLED !== 'false',
  log = (result) => console.log('Slack ambient banter:', JSON.stringify(result)),
}) {
  const busy=new Set();
  return {
    async handle(event, botId, team,existingId) {
      const STATE_KEY='slack-banter:'+event?.channel;
      if (!socialEnabled() || expression?.().allowBanter === false || !enabled() || !botId || !eligibleEvent(event, botId, clock())) return { status: 'ineligible' };
      // Drop overlapping chatter instead of building a queue of stale jokes behind work.
      if (busy.has(event.channel)) return { status: 'busy' };
      busy.add(event.channel);
      const finish = result => { log({ ...result, channel: event.channel, event_ts: event.ts }); return result; };
      try {
        if (financialContent(event.text))return finish({status:'sensitive_input'});
        if (await participation?.limited(team,event.user,event.channel,event.thread_ts || 'main')) return { status:'quiet' };
        const now = clock();
        const state = currentState(loadMarkers()[STATE_KEY], now);
        if (state.disabled) return finish({ status: 'disabled' });
        if (Number(event.ts) <= Number(state.last_event_ts || 0)) return finish({ status: 'duplicate' });
        if (now - (state.last_check_at || 0) < 15000 || (state.evaluations || 0) >= 80) {
          return finish({ status: 'evaluation_limit' });
        }
        const conversation = event.thread_ts || 'channel';
        // Reply threads may address Nora without her name. Look only in this channel/thread.
        if (!await audience(event,team,botId))return finish({status:'excluded'});
        const load=()=>event.thread_ts ? readThread(event.channel,event.thread_ts) : readChannel(event.channel,undefined,12);
        const raw=await load();
        if (!Array.isArray(raw))return finish({status:'context_unavailable'});
        const latest=list=>{
          const m=list?.at(-1);
          return m?.user===event.user && m.ts===event.ts && m.text===event.text && !m.edited &&
            !m.app_id && !m.bot_id && !m.reactions?.some(r=>r.users?.includes(botId));
        };
        if(!latest(raw))return finish({status:'superseded'});
        const invitationPossible=raw.some(m=>m.user===botId && Number(m.ts)<Number(event.ts)
          && (m.ts===event.thread_ts || now-Number(m.ts)*1000<CONTEXT_MS));
        if (!replyAllowed(state, { now, addressed:invitationPossible, conversation }))return finish({status:'reply_limit'});

        // Claim before the model call. Retried webhook deliveries and restarts cannot replay it.
        const { result: claimed } = await mutateMarkers(markers => {
          const latest = currentState(markers[STATE_KEY], now);
          if (latest.disabled || Number(event.ts) <= Number(latest.last_event_ts || 0)) return false;
          markers[STATE_KEY] = { ...latest,
            set_at: new Date(now).toISOString(), last_event_ts: event.ts, last_check_at: now,
            evaluations: (latest.evaluations || 0) + 1, status: 'evaluating' };
          return true;
        }, { strict: true });
        if (!claimed) return finish({ status: 'duplicate_or_disabled' });
        const messages = raw.filter(message => Number(message.ts) < Number(event.ts)
          && now - Number(message.ts) * 1000 <= CONTEXT_MS
          && (!message.subtype || message.user === botId)
          && ((!message.bot_id && !message.app_id) || message.user === botId)
          && !financialContent(message.text || ''))
          .slice(-11).map(message => ({ speaker: message.user === botId ? 'Nora' : message.user,
            text: (message.user === botId ? socialLine(message.text) : String(message.text || '')).slice(0, 1000) }));
        const reactionCount=m=>m?.reactions?.reduce((n,r)=>n+r.count,0)||0;
        const current=raw.find(m=>m.ts===event.ts);
        const activity={reactions:reactionCount(current),recent_reactions:raw.slice(-6).map(reactionCount),
          participated_today:state.total_count,minutes_since_participating:state.last_send_at?Math.floor((now-state.last_send_at)/MINUTE):null,
          last_participation:state.last_kind};
        const record=async(status,kind,ts,emoji)=>{
          if(!auditLog)return;
          const id=existingId || (await auditLog.recordInbound({channelId:event.channel,channelType:event.channel_type,userId:event.user,
            inboundTs:event.ts,threadTs:event.thread_ts,inboundText:'',metadata:{shared:true,ambient:true}})).interaction_id;
          await auditLog.mark(id,{handling_status:status,response_kind:kind,responded:status==='delivered',
            metadata:{ambient:true,team,...(emoji && {emoji})},response_slack_timestamps:ts?[ts]:[]});
        };
        // Randomness changes the format of an otherwise eligible reply, never the decision to
        // interrupt. The model still has to find a fitting reaction and may choose silence.
        const offeredGifs = random() < (expression?.().gifProbability ?? 0.3) ? availableBanterGifs(state, now) : [];
        const decision = await draft({ activity, expression:expression?.().instruction, recent_conversation: messages,
          current_message: { speaker: event.user, text: event.text },
          available_gifs: offeredGifs.map(gif => ({ id: gif.id, description: gif.alt, use: gif.use })) }, {capabilities});
        if(decision?.pause===true){
          await participation?.pause(team,event.channel,event.thread_ts || 'main');
          return finish({status:'quiet'});
        }
        const info = capabilities && decision?.participation==='capability';
        const emoji=typeof decision?.reaction==='string' && !decision.gif && !decision.reply && !decision.participation
          && socialReply('REACT '+decision.reaction)?.emoji;
        const reply = !decision?.reaction && (info || ['invited','unprompted'].includes(decision?.participation))
          ? safeReply(decision.reply, financialContent) : null;
        const addressed = invitationPossible && (info || decision?.participation === 'invited');
        const repeated = reply && messages.some(message => message.speaker === 'Nora'
          && message.text.trim().toLowerCase() === reply.toLowerCase());
        if ((!emoji && !reply) || repeated) {
          await mutateMarkers(markers => { markers[STATE_KEY].status = 'silent'; }, { strict: true });
          if(decision?.reply===null && !decision.reaction)await record('no_response_needed','silence');
          return finish({ status: 'silent' });
        }
        // Reserve the allowance BEFORE Slack. An uncertain send consumes it and is never retried.
        // This deliberately prefers a missed joke to duplicate messages after a network failure.
        if (await participation?.limited(team,event.user,event.channel,event.thread_ts || 'main')) return finish({status:'quiet'});
        if(!await audience(event,team,botId,true) || !latest(await load()))
          return finish({status:'superseded'});
        const sendAt = clock();
        let gif = null;
        const { result: reserved } = await mutateMarkers(markers => {
          const latest = currentState(markers[STATE_KEY], sendAt);
          if (!socialEnabled() || latest.disabled || expression?.().allowBanter === false || !enabled() || !replyAllowed(latest, { now: sendAt, addressed, conversation })) return false;
          gif = !info && offeredGifs.some(item => item.id === decision.gif)
            ? availableBanterGifs(latest, sendAt).find(item => item.id === decision.gif) || null : null;
          markers[STATE_KEY] = { ...latest, status: 'sending', last_send_at: sendAt, last_kind:emoji?'reaction':'reply',
            total_count: (latest.total_count || 0) + 1,
            unprompted_count: (latest.unprompted_count || 0) + (addressed ? 0 : 1),
            last_unprompted_at: addressed ? latest.last_unprompted_at : sendAt,
            conversation, streak: latest.conversation !== conversation
              || sendAt - (latest.last_send_at || 0) >= CONTEXT_MS ? 1 : (latest.streak || 0) + 1,
            ...(emoji ? {} : gif ? { last_gif_at: sendAt, last_gif_id: gif.id, text_replies_since_gif: 0 }
              : { text_replies_since_gif: (latest.text_replies_since_gif || 0) + 1 }) };
          return true;
        }, { strict: true });
        if (!reserved) return finish({ status: 'reply_limit' });
        // Keep a channel exchange inline, and an existing thread inside that same thread.
        const receipt = emoji ? {ok:(await react(event.channel,event.ts,emoji)).reacted} : gif ? await send(event.channel, reply, undefined, { gifId: gif.id })
          : await send(event.channel, reply, undefined);
        await mutateMarkers(markers => { Object.assign(markers[STATE_KEY], {
          status: receipt?.ok ? 'sent' : 'delivery_uncertain', last_reply_ts: receipt?.ts || null,
          last_reply_gif_id: receipt?.gif_id || null,
        }); }, { strict: true });
        const kind=emoji?'reaction':'channel_reply';
        await record(receipt?.ok?'delivered':'unconfirmed',kind,receipt?.ts,emoji);
        return finish({ status: receipt?.ok ? 'sent' : 'delivery_uncertain',kind,ts:receipt?.ts || null });
      } catch {
        // Optional conversation must never emit an error/fallback into the channel.
        return finish({ status: 'failed_silent' });
      } finally { busy.delete(event.channel); }
    },
  };
}

module.exports = { createAmbientBanter, draftBanter, eligibleEvent, safeReply, socialLine,
  currentState, replyAllowed };
