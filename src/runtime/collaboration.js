'use strict';

const axios = require('axios');
const { meetingStatus } = require('../surfaces/slack/meeting-status');
const { collaborationStore } = require('./collaboration-store');
const { deliveryRevision, groupReadScope, policy, slackScope, meetingScope, enrolled, workspaceKnowledge } = require('./access-context');
const { knowledgeService } = require('./knowledge-service');
const { answerKnowledge } = require('./knowledge-answer');
const { zoomMeetings } = require('../integrations/zoom-meetings');
const { meetingService } = require('../surfaces/meeting/meeting-service');
const { voiceLookup } = require('../surfaces/meeting/live-lookup');
const { scopedConversations } = require('../surfaces/slack/scoped-conversation');
const { registerCommands } = require('../surfaces/slack/meeting-commands');
const { meetingDmScope, meetingDm } = require('../surfaces/slack/meeting-dm');

function createCollaboration({ app, db, getGoogleAccessToken, loadCalendarState, directory, expression, publicNews, financial, twGet, transcript, serialize, track, botId,
  join, recoverBot, observe, leave, onMute, chat, post, statusReceipt, engage, reviewFeedback, taskIntake, desktop, callKnowledgeTool, renewalAccess, readReceipt }) {
  const store = collaborationStore({ db, directory });
  const scope = origin => origin.meetingOnly || !enrolled(policy(), origin) ? meetingDmScope(origin) : slackScope(policy(), origin);
  const affect = require('./brain/affect').createAffectLayer({ store, expression, financial });
  const knowledge = knowledgeService({ financial, twGet, transcript, callKnowledgeTool });
  const agency = require('./brain/agency-brief').agencyBriefs({store,db,twGet,financial,affect,call:callKnowledgeTool});
  const documents = require('./brain/agency-documents').agencyDocuments({store,knowledge});
  const githubPolicy=JSON.parse(process.env.NORA_GITHUB_POLICY||'null');
  const github=githubPolicy&&require('./brain/github-sync').activitySync({store,financial,policy:githubPolicy,
    app:require('../integrations/github-activity').config()});
  if(github)require('../routes/agency-github')(app,github);
  const semantic = process.env.NORA_SEMANTIC_SEARCH!=='0' && db?.dbEnabled?.() ?
    require('./brain/semantic-context').semanticContext({db,store,knowledge,financial,github}) : null;
  const context = require('./brain/internal-context').internalContext({store,semantic,github,directory:knowledge.directory});
  const answer = async options => {
    const shared=options.scopeNow()?.workspace && briefs.enabled();
    if(shared)await agency.warm();
    const client=shared && (agency.client(options.question) ||
      (options.decision || options.appraisal)?.route==='followup' && agency.client(options.history?.at(-1)?.question||''));
    const scopeNow=()=>require('./access-context').clientKnowledge(options.scopeNow(),client);
    return answerKnowledge({ ...options,scopeNow,affect,expression,publicNews,internalContext:context,financial,lookup:knowledge });
  };
  const authorized = origin => process.env.NORA_ZOOM_ENABLED === '1' && scope(origin)?.actions.includes('meet');
  const ready = () => Boolean(process.env.NORA_ZOOM_HOST_VERIFIED === '1' && process.env.NORA_ZOOM_HOST && process.env.NORA_ZOOM_ACCOUNT_ID &&
    process.env.NORA_ZOOM_CLIENT_ID && process.env.NORA_ZOOM_CLIENT_SECRET);
  const permitted = origin => Boolean(scope(origin)?.actions.includes('meet'));
  async function slack(method, body, verb = 'post') {
    const { data } = await axios.request({ method: verb, url: 'https://slack.com/api/' + method,
      ...(verb === 'get' ? { params: body } : { data: body }), headers: { Authorization: 'Bearer ' + process.env.SLACK_BOT_TOKEN }, timeout: 5500 });
    if (method === 'users.lookupByEmail' && data.error === 'users_not_found') return { user: null };
    if (!data.ok) throw Object.assign(new Error('Slack could not deliver the meeting status.'),
      {retrySafe:data.error==='ratelimited'});
    return data;
  }
  const notify = meetingStatus({ store, serialize, permitted, slack, statusReceipt });
  const zoom = zoomMeetings();
  const meetings = meetingService({ store, zoom, join, recoverBot, observe, leave, onMute, notify, authorized, permitted, ready });
  async function reserve(origin, requestId, intent) {
    if (!enrolled(policy(), origin) && meetingDmScope(origin)) origin = { ...origin, meetingOnly: true };
    if (intent.topic && financial(intent.topic)) throw new Error('This topic is restricted.');
    const key = await meetings.request({ origin, requestId, ...intent });
    const m = await store.read(key);
    const sharedRequest = m && (m.origin.user !== origin.user || m.origin.channel !== origin.channel ||
      (m.origin.thread || '') !== (origin.thread || ''));
    return { key, sharedRequest };
  }
  async function run(key) {
    await notify(key);
    await meetings.advance(key);
  }
  function unavailable(origin, intent) {
    return authorized(origin) && !intent.url && !ready() ? 'The Zoom host has not been verified for calls without a host present.' :
      'I could not start a meeting with the current access and configuration.';
  }
  async function command(origin, requestId, intent) {
    let admission;
    try { admission = await reserve(origin, requestId, intent); }
    catch { await post(origin, unavailable(origin, intent)); return; }
    if (admission.sharedRequest) {
      if (authorized(origin)) await post(origin, 'Nora already has a request for the Zoom link you supplied.');
      return;
    }
    await run(admission.key);
  }
  const renewals = require('../surfaces/slack/software-renewals').softwareRenewals({
    config: JSON.parse(process.env.NORA_SOFTWARE_RENEWALS || 'null'), store, slack, post, botId, ...renewalAccess,
    token: async () => {
      if (loadCalendarState()?.google_email !== 'nora@limelightmarketing.com') throw Error('Unexpected Google identity');
      return getGoogleAccessToken();
    }
  });
  registerCommands(app, { track, reserve, run, unavailable, control: meetings.control, scope, confirmRenewal:renewals.button,
    confirmTime: payload=>timeBilling.button(payload) });
  require('../surfaces/meeting/desktop-transport').registerDesktop(app, { store, policy, scope, onMute, ...desktop });
  const tasks = require('../surfaces/slack/scoped-task').scopedTasks({ db, store, financial, ...taskIntake });
  // A Slack-only rollout keeps previously verified meeting invitations on their existing path.
  const slackPolicy = () => policy() || policy('NORA_SLACK_KNOWLEDGE_POLICY');
  const conversationScope = origin => {
    const cfg=slackPolicy();
    const bound=slackScope(cfg,origin);
    const read=origin.user && workspaceKnowledge(cfg,origin.team,origin.channel);
    if(!read)return bound;
    if(bound && JSON.stringify(bound.resources)===JSON.stringify(read.resources))return {...bound,workspace:origin.team};
    return read;
  };
  const group = {
    scope: origin => process.env.NORA_KNOWLEDGE_ENABLED==='1' && origin.user &&
      workspaceKnowledge(slackPolicy(),origin.team,origin.channel) ||
      groupReadScope(slackPolicy(), origin, process.env.NORA_KNOWLEDGE_ENABLED === '1'),
    async answer(options){
      const scope=options.scopeNow();
      if(!scope?.workspace || !briefs.enabled())return answer(options);
      const {question,history,signal}=options;
      const appraisal=await affect.social.plan(question,{},history.slice(-3).filter(t=>t.question)
        .map(t=>({role:'user',content:t.question})),signal);
      const {briefIntent,historyClient}=require('./brain/agency-delivery');
      const intent=briefIntent(appraisal);
      if(intent.asking || activity?.requested(appraisal)){
        await agency.warm();
        const client=agency.client(question) || historyClient(intent);
        if(activity?.requested(appraisal))return activity.respond(question,appraisal,null,async()=>{
          const workspace=options.scopeNow()?.workspace;
          return {team:workspace,workspace,users:[]};
        },signal);
        if(client)return briefs.respond(question,client,()=>({scope:options.scopeNow(),users:[],channel:true}),signal,null,intent);
      }
      return answer({...options,appraisal});
    },
  };
  function threadRevision(origin) {
    const cfg = slackPolicy();
    if (cfg && origin.team !== cfg.workspace) return null;
    if (!enrolled(cfg, origin) || conversations.legacy(cfg, origin)) return 'legacy';
    return process.env.NORA_FOLLOWUPS_ENABLED === '1' && conversationScope(origin)?.revision;
  }
  const access = require('./brain/agency-access').agencyAccess({db,store,slack,twGet});
  const timeBilling = require('../surfaces/slack/time-billing').timeBilling({access,store,slack,post,botId,
    get:twGet,send:taskIntake?.send,financial});
  const quality = require('./interaction-quality').interactionQuality({db,store,financial,readReceipt});
  const learning=require('./brain/learning').learning({store,quality,financial});
  require('../routes/learning')(app,learning);
  const personal = require('../surfaces/slack/working-memory').workingMemory({store,access,financial,historyRows:db.listSlackConversationAudit});
  const guide = require('../surfaces/slack/staff-guide').staffGuide({store,access,policy:slackPolicy,financial,post,serialize,
    style:source=>affect.social.current(personal.profile(source))});
  const participation = require('./brain/social/participation').participation({store,avoidHumor:personal.avoidHumor});
  const prioritize = require('./brain/social/triage').triage({access,twGet,financial,legacyTurn,expression});
  const historyDirectory = require('./brain/history-directory').historyDirectory({store,access,workspace:()=>slackPolicy()?.workspace});
  const history = require('./brain/agency-history').agencyHistory({db,store,financial,semantic,directory:historyDirectory});
  const sessions=require('./pm/sessions');
  const pm=require('./pm/manager').projectManagement({store,db,access,slack,twGet,financial,expression,agency,history,botId,
    pmReceipt:(origin,ts)=>statusReceipt?.(origin,ts,'pm_reply'),
    meetings,authorized,calendar:sessions.calendarTools(getGoogleAccessToken,loadCalendarState,axios,store)});
  require('../routes/pm')(app,pm);
  const activity=github&&require('./brain/github-answers').githubAnswers({github,access,history,policy:githubPolicy,semantic,briefs:agency,financial});
  const briefs = require('./brain/agency-delivery').agencyDelivery({github:activity,semantic,personal,briefs:agency,access,history,documents,store,financial,reviews:affect.reviews,
    serialize,post,botId,slackScopeNow:conversationScope,workspace:()=>slackPolicy()?.workspace});
  const conversations = scopedConversations({ social:affect.social, personal, policy: slackPolicy, scope: conversationScope, store, answer, command, post, serialize, botId, engage, reviewFeedback, financial,
    taskIntake: input=>tasks({...input,scopeNow:()=>slackScope(slackPolicy(),input.origin)}), reviews:affect.reviews });
  const feedback = require('./brain/affect/slack').privateAnswerFeedback({ layer: affect, access, workspace: () => slackPolicy()?.workspace,
    scope: conversationScope, botId, post, answer, briefs, directory: agency, serialize, financial });
  async function inbound(body, attestation) {
    if (await renewals.inbound(body,attestation)) return true;
    const e=body.event;
    if(e?.type==='app_mention' && e.channel_type!=='im' && !e.subtype && !e.bot_id && !e.app_id && e.user &&
      e.text && require('./source-attestation').audit(attestation).complete_chain_verified){
      const text=e.text.replace('<@'+botId()+'>','').trim();
      await require('../surfaces/slack/turn').classify(e,attestation,affect.social,text);
    }
    if (await feedback(body,attestation) || await briefs.inbound(body,attestation)) return true;
    const event = body.event || {};
    const origin = { team: body.team_id, user: event.user, channel: event.channel, direct: event.channel_type === 'im' };
    if (briefs.enabled() && origin.direct && process.env.NORA_AGENCY_MEETING_ACTORS?.split(',').includes(origin.team+':'+origin.user)
      && require('../surfaces/slack/meeting-commands').meetingIntent(event.text||'',false,require('../surfaces/slack/turn').turn(event))) {
      if(!require('./source-attestation').audit(attestation).complete_chain_verified)return true;
      if(!await access.staff([origin.user],origin.team).catch(()=>false)) {
        await post(origin,'I could not verify your agency meeting access.');return true;
      }
    }
    if (!policy() && enrolled(slackPolicy(), origin)) {
      if (process.env.NORA_ZOOM_ENABLED === '1' && await meetingDm(body, attestation, command, post, ready)) return true;
      const binding = slackPolicy()?.actors?.[origin.user];
      const staffDm = origin.direct && binding?.existingSlackTools === true && binding.dmChannel === origin.channel && Boolean(conversationScope(origin));
      if (!staffDm || await conversations.knowledgeTurn(origin, event)) return conversations.inbound(body, attestation, staffDm);
      return false;
    }
    if (!enrolled(policy(), origin)) {
      const decision=require('../surfaces/slack/turn').turn(event);
      if(briefs.enabled() && conversationScope(origin)?.workspace &&
        (origin.direct ? await conversations.knowledgeTurn(origin,event) :
          event.type==='app_mention' && decision?.route==='knowledge'))
        return conversations.inbound(body,attestation,true);
      return process.env.NORA_ZOOM_ENABLED === '1' && await meetingDm(body, attestation, command, post, ready);
    }
    return conversations.inbound(body, attestation);
  }
  async function voice(bot, tokenRecord, roster = () => null) {
    if (!tokenRecord || tokenRecord.bot_id!==bot) return null;
    const key = tokenRecord.meetingKey;
    // Calendar and manually joined Recall sessions can predate the durable
    // meeting service. Bind reads to their validated bot token, with no actor.
    const m = key ? await store.read(key) : {origin:{calendar:true,team:slackPolicy()?.workspace},
      room:{id:bot},bot,expires:Infinity};
    if(!key && (!m.origin.team || !briefs.enabled()))return null;
    if (!m || m.ending || m.expires <= Date.now() || (m.bot && m.bot !== bot) || ['ended','cancelled','failed'].includes(m.state)) throw new Error('Meeting has ended.');
    const meetingRequest = { ...m.origin, roomId: m.room.id };
    const meetingAccess = () => m.origin.meetingOnly
      ? meetingDmScope(m.origin) && (meetingScope(policy('NORA_MEETING_DM_KNOWLEDGE_POLICY'), meetingRequest, roster()) || meetingDmScope(m.origin))
      : meetingScope(policy(), meetingRequest, roster());
    const scopeNow=()=>{
      const read=workspaceKnowledge(slackPolicy(),m.origin.team,'zoom:'+bot);
      if(read)return read;
      const shared=meetingAccess();
      if(!shared)return shared;
      const fingerprint=require('./brain/github-answers').rosterRevision(roster());
      return {...shared,revision:shared.revision+':'+fingerprint};
    };
    const agencyRoom = () => briefs.enabled() && !!m.origin.team && m.origin.team === slackPolicy()?.workspace;
    if(agencyRoom())await agency.warm();
    const valid=()=>m.expires>Date.now() && (key ? Boolean(authorized(m.origin)) : tokenRecord.bot_id===bot);
    const canLookup = () => process.env.NORA_VOICE_LOOKUPS_ENABLED === '1' && process.env.NORA_KNOWLEDGE_ENABLED === '1'
      && valid() && (Boolean(scopeNow()?.resources.length) || agencyRoom());
    const {briefIntent,taskPointers,historyClient}=require('./brain/agency-delivery');
    async function voiceAnswer(options) {
      const scopedAnswer=()=>answer({...options,scopeNow:()=>
        require('../surfaces/meeting/spoken-clients').spokenScope(scopeNow(),options)});
      // Without an assessed intent a delegated lookup can pick an
      // unrelated shared source, even for a private history question.
      if(!options.decision && agencyRoom())return {text:'I missed which records you meant. Could you say that again?',sources:[]};
      const priorTurn=options.history?.at(-1)?.briefTurn;
      const named=agencyRoom() && agency.client(options.question);
      // A named client can be the entire next utterance after a broad
      // question. Resolve it against the live directory before reusing scope.
      if(named && options.decision?.route==='followup' && !options.decision.sources?.length &&
          (!priorTurn || priorTurn.client!==named.name) && ['overview','another','ordinary'].includes(options.decision.detail))
        options={...options,roundup:false,decision:{...options.decision,route:'brief',detail:'overview',focus:'current'}};
      const automatic=activity?.overview(options.decision) && named && !options.roundup && !options.appraisal?.organization;
      if(automatic || activity?.requested(options.decision,priorTurn)){
        const result=await activity.respond(options.question,options.decision,priorTurn,async()=>
          agencyRoom() && scopeNow()?.workspace ? {team:m.origin.team,workspace:m.origin.team,users:[],spoken:true} :
          githubPolicy.zoom && agencyRoom() && require('./brain/github-audience').githubAudience({
            current:roster(),scope:scopeNow(),meeting:m,bot,store,access
          }),automatic?AbortSignal.any([options.signal,AbortSignal.timeout(8000)]):options.signal);
        // Missing optional evidence must not turn a routine brief into an access error.
        if(result.sources.length || !(automatic || priorTurn?.combined && activity.continuation(options.decision,priorTurn)))return result;
      }
      if (!agencyRoom() || options.appraisal?.organization) return scopedAnswer();
      const intent=briefIntent(options.decision,priorTurn);
      const types=options.decision?.sources||[];
      const requested=types.filter(t=>['teamwork','wiki','fleet'].includes(t));
      if(options.roundup && !named && (!priorTurn?.client || options.decision.route==='roundup' || options.decision.detail==='another')){
        if(!scopeNow()?.workspace)return scopedAnswer();
        return require('./brain/agency-delivery').spokenRoundup({...options,store,briefs:agency,financial,scopeNow});
      }
      if(!intent.asking && (!named && !requested.length || types.length && !requested.length))return scopedAnswer();
      const question=options.question;
      const client=named || historyClient(intent,priorTurn?.client) ||
        (intent.continuing && options.decision?.detail!=='correction' && agency.client(priorTurn.client));
      if(!client)return {text:options.unmatchedQuestion || 'Which client or project do you mean?',
        needsProject:!options.unmatchedQuestion,sources:[]};
      const prior=priorTurn?.client===client.name ? priorTurn : undefined;
      const audience=()=>scopeNow()?.workspace ? {scope:scopeNow(),users:[]} : require('./brain/history-directory').meetingReaders({
        roster,scopeNow,directory:historyDirectory,team:m.origin.team
      });
      const result=await briefs.respond(question,client,audience,options.signal,prior,{...intent,spoken:true,requested,
        historyDraft:options.historyDraft,readback:options.decision?.readback});
      return {...result,briefTurn:result.clarify ? prior : {client:client.name,tasks:taskPointers(result.sources),
        route:intent.route,callDate:intent.callDate,detail:intent.detail,question:intent.citing?prior?.question:question,urls:result.sources.map(s=>s.url)}};
    }
    const isDesktop = key?.startsWith('collab:desktop:');
    const allowAudio = session => !key || m.origin.meetingOnly || isDesktop || require('../surfaces/meeting/participant-audio').humanSpeaking(session);
    const allowTranscript = id => !key || m.origin.meetingOnly || isDesktop || roster()?.get(String(id))?.human === true;
    const directCaller = () => require('../surfaces/meeting/participant-audio').singleCaller(m, roster());
    const shared = scopeNow();
    if(semantic && !m.muted && canLookup())semantic.warm();
    const resources = (m.resources || []).filter(id => shared?.resources.includes(id));
    const titles = resources.map(id => shared.catalog[id].title).filter(title => title && !financial(title));
    const context = titles.length ? JSON.stringify({ priorSharedSourceTitles: titles }) : '';
    return { mode: m.mode, muted: m.muted, calendarToken:!key, facilitating:!!m.origin.pmProject, directCaller, key, scopeNow, context, allowAudio, allowTranscript, canLookup, valid,
      async greet() {
        if(!key)return false;
        const claim = await store.update(key, cur => !cur.greeted && !cur.muted && cur.mode === 'conversation' && cur.state === 'in_call'
          ? { ...cur, greeted: true } : null);
        return claim.changed;
      },
      mute: async () => {
        if(!key)return onMute(bot,true);
        const until = Date.now() + 60000;
        await store.update(key, cur => cur.state === 'ended' ? null : { ...cur, muted: true, quietUntil: until });
        await onMute(bot, true);
        const timer = setTimeout(() => resumeQuiet(key, until).catch(() => {}), 60000);
        timer.unref?.();
      },
      bridge: opts => voiceLookup({ ...opts, direct: opts.direct || directCaller, bot, store, answer:voiceAnswer, financial, scopeNow, canLookup,
        recap: (q, excerpts, turns, signal, context) => require('../surfaces/meeting/discussion-answer').answerDiscussion(q, excerpts, turns, signal, financial, context),
        references: async (sources, active) => {
          if (!active() || !sources.length || sources.some(s=>s.resource?.startsWith('agency:github:'))) return '';
          const links = sources.map(s => s.title + ' ' + s.url).join('\n');
          if (!isDesktop) {
            try { await chat(bot, links); return 'References are in meeting chat.'; } catch {}
          }
          const destination = scope(m.origin);
          if (active() && !m.origin.calendar && destination && sources.every(s => destination.resources.includes(s.resource))
            && policy()?.allowOriginReferences === true) {
            const receipt = await post(m.origin, links);
            if (receipt?.ok) return 'References are in the originating Slack conversation.';
          }
          return 'Reference links could not be posted in this call.';
        } }),
    };
  }
  async function resumeQuiet(key, until) {
    const result = await store.update(key, cur => cur?.quietUntil === until && cur.muted && cur.state !== 'ended' && authorized(cur.origin)
      ? { ...cur, muted: false, quietUntil: null } : null);
    if (result.changed) {
      await onMute(result.value.bot, false);
      if (!key.startsWith('collab:desktop:')) await notify(key);
    }
  }
  let ticking = false;
  async function tick({ signal } = {}) {
    if (ticking || (!policy() && !process.env.NORA_MEETING_DM_ACTORS)) return;
    ticking = true;
    try {
      for (const kind of ['desktop', 'meeting']) {
        for (const { key, value } of await store.scan(kind)) {
          if (value?.quietUntil && value.quietUntil <= Date.now()) await resumeQuiet(key, value.quietUntil);
        }
      }
      await meetings.tick(signal);
    } finally { ticking = false; }
  }
  async function botDm(body, url) {
    const cfg = policy();
    if (!cfg) return false;
    const channel = body.event.channel;
    const user = cfg.zoomDmOwners?.[channel];
    const origin = { team: body.team_id, channel, user, direct: true };
    if (user && authorized(origin)) await command(origin, body.event_id, { url, mode: 'conversation' });
    return true;
  }
  const calendar = async event => await sessions.onCalendar(event,{store,meetings}) ||
    require('../surfaces/meeting/calendar-collaboration').calendarCollaboration(meetings, policy(), event);
  function legacyTurn(user, channel, direct, team) {
    const cfg = policy();
    const origin = { user, channel, direct, team };
    return !enrolled(cfg, origin) || conversations.legacy(cfg, origin);
  }
  const spokenTasks = require('../surfaces/meeting/spoken-task-runtime').meetingTasks({access,zoom,store,financial,slack,taskIntake,legacyTurn});
  async function assist(event,source,decision,profile,prepare) {
    if(!decision.personal && decision.kind!=='prepare' && !decision.organization)return false;
    if(!event || event.file_ids?.length || event.subtype || !require('../surfaces/slack/drive-pdfs').signedActor(event,source))return false;
    if(decision.organization) {
      const team=source.source_snapshot.team_id;
      const origin={team,user:event.user,channel:event.channel,direct:true};
      if(!conversationScope(origin))return false;
      return conversations.inbound({event,team_id:team},source,false,decision);
    }
    if(decision.kind==='prepare'&&prepare&&!event.thread_ts&&agency.client(event.text)){
      const message=await prepare(event,source,true);
      if(message!=null){
        if(message)await post({channel:event.channel,inboundTs:event.ts},message);
        return true;
      }
    }
    if(decision.kind==='prepare')return briefs.inbound({event,team_id:source.source_snapshot.team_id},source,true);
    if(!decision.personal)return false;
    const reply=await prioritize(event,source,profile,decision);
    if(!reply)return false;
    await post({channel:event.channel,thread:event.thread_ts,inboundTs:event.ts},reply);
    return true;
  }
  return { pm, timeBilling, tutorialSources:{scope:conversationScope,lookup:knowledge}, jobRevision:origin=>deliveryRevision(slackPolicy(),origin,threadRevision),
    connectorDm:(body,source)=>require('../surfaces/slack/connector-dm').respond(body,source,
      {conversations,briefs,social:affect.social,db,store,post,financial}),
    group, social:affect.social, guide, assist, participation, quality, learning, personal, agency, access, history, documents, context, meetings, spokenTasks, command, voice, conversations, inbound, store, tick, scope, authorized, calendar, botDm, legacyTurn, threadRevision };
}
module.exports = { createCollaboration };
