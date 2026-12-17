'use strict';

const {decision,followsReview}=require('./teamwork-reply');
const {randomBytes} = require('node:crypto');
const {keyFor} = require('../../runtime/collaboration-store');
const attestation = require('../../runtime/source-attestation');
const {signedActor} = require('./drive-pdfs');
const {definition:moveTool,timeMoves} = require('./time-moves');

const definition = {
  name: 'teamwork_preview_time_billing',
  description: 'Prepare a private, read-only review of changing existing Teamwork time logs to billable or non-billable. Use project for everyone on one project only when explicitly requested, mine for all of the sender\'s entries there, or entries for specific time log IDs. Never broaden a filtered request. Resolve entries from live data. Ask for a name, date or link if the selection is ambiguous. Never ask the requester for IDs. Never use task IDs as log IDs. The server supplies the review and handles separate confirmation. Do not use any other tool for this change.',
  input_schema: {type:'object', additionalProperties:false, required:['project_id','scope','billable'],
    properties:{project_id:{type:'integer',minimum:1}, scope:{type:'string',enum:['project','mine','entries']},
      billable:{type:'boolean'},entry_ids:{type:'array',maxItems:100,items:{type:'integer',minimum:1}}}}
};
const positive = n => Number.isSafeInteger(n) && n>0;
const path = id => '/projects/api/v3/time/'+id+'.json';
const label = value => value ? 'billable' : 'non-billable';
const unavailable = "I couldn't verify access to those time entries. Nothing changed. Check the project link and your Teamwork permissions.";
const stale = "That review is no longer available. Ask me for a fresh review before trying again.";
const stamp = t => JSON.stringify([t.id,t.projectId,t.userId,t.taskId,t.timeLogged,t.minutes,t.updatedAt,t.isBillable]);
function editable(t) {
  return t.deleted===false && t.isLocked===false && t.verified===false &&
    t.projectBillingInvoiceId===null && t.projectBillingInvoice===null &&
    typeof t.isBillable==='boolean' && t.isBillable===t.billable && !!t.updatedAt;
}

function timeBilling({access,store,get,send,financial,slack,post,botId,history,thread,now=Date.now}) {
  const turns = new WeakMap();
  const moves = timeMoves({get,send,authorize,list,editable,stamp,financial});
  async function authorize({user,team}, project, scope) {
    const [member] = await access.verifiedStaff([user],team) || [];
    const id = member?.person.id;
    if (!positive(id)) throw Error('Unverified requester');
    const base = '/projects/api/v3/projects/'+project;
    const {person,included} = await get(base+'/people/'+id+'.json?include=permissions');
    const p = included?.projectPermissions?.[id];
    if (person?.id!==id || p?.active!==true || p.canAccess!==true || p.isArchived!==false || p.inOwnerCompany!==true ||
        p.viewTime!==true || p.addTime!==true) throw Error('No project access');
    const admin = p.viewAllTimeLogs===true && (p.projectAdministrator===true || person.isAdmin===true);
    if (scope==='project' && !admin) throw Error('Project admin required');
    return {id,admin,base,siteAdmin:admin && person.isAdmin===true};
  }

  async function list(base,project) {
    const logs = new Map();
    for (let page=1; page<=40; page++) {
      const {timelogs,meta} = await get(base+'/time.json?pageSize=250&page='+page);
      const m = meta?.page;
      if (!Array.isArray(timelogs) || m?.pageOffset!==page-1 || typeof m.hasMore!=='boolean') return null;
      for (const t of timelogs) {
        if (!positive(t.id) || t.projectId!==project || !positive(t.userId) || logs.has(t.id)) return null;
        logs.set(t.id,t);
      }
      if (!m.hasMore) {
        if (m.count!==logs.size) return null;
        break;
      }
      if (page===40 || !timelogs.length) return null;
    }
    return logs;
  }

  async function preview(ctx,input,move) {
    // A prior conversation cannot substitute a different project for a signed Slack link.
    const projects=move?[input.source_project_id,input.target_project_id]:[input.project_id];
    if(ctx.links.some(id=>!projects.includes(id)))
      return 'The projects don’t match your Teamwork link. Please confirm the source and destination. Nothing changed.';
    if(move){
      const plan=await moves.preview(ctx,input);
      return typeof plan==='string'?plan:save(ctx,plan);
    }
    const {project_id:project,scope,billable,entry_ids:ids=[]} = input;
    if (!positive(project) || !['mine','project','entries'].includes(scope) || typeof billable!=='boolean' ||
        !Array.isArray(ids) || (scope==='entries')!==Boolean(ids.length) || !ids.every(positive) ||
        ids.length>100 || new Set(ids).size!==ids.length ||
        Object.keys(input).some(k=>!Object.hasOwn(definition.input_schema.properties,k)))
      return 'I need one project and an exact scope. For a subset, tell me which entries to use.';
    const auth = await authorize(ctx,project,scope);
    const {project:info} = await get(auth.base+'.json');
    if (info?.id!==project || info.status!=='active') return unavailable;
    const logs = await list(auth.base,project);
    if (!logs) return unavailable;
    const chosen = scope==='entries' ? ids.map(id=>logs.get(id)) :
      [...logs.values()].filter(t=>scope==='project' || t.userId===auth.id);
    if (chosen.some(t=>!t || (!auth.admin && t.userId!==auth.id))) return unavailable;
    const already = chosen.filter(t=>t.isBillable===billable && t.billable===billable).length;
    const changes = chosen.filter(t=>editable(t) && t.isBillable!==billable);
    const skipped = chosen.length-already-changes.length;
    const title = String(info.name||'').replace(/\u2014/g,'-').replace(/[<>@*_~`\r\n]/g,' ').slice(0,100);
    const target = title && !financial(title) ? title.replace(new RegExp(' - '+project+'$'),'') : 'This project';
    const range = scope==='project' ? 'Everyone, all dates' : scope==='mine' ? 'Only your entries, all dates' : ids.length+' selected entries';
    const summary = target+'\n'+range+'. '+already+' already '+label(billable)+'. '+skipped+' protected or unverifiable.';
    if (!changes.length) return summary+' No changes needed or available.';
    if (changes.length>100) return summary+' I found '+changes.length+' changes. Which group of up to 100 should I start with?';
    const bulk = scope==='project' && auth.siteAdmin && !skipped;
    const question = summary+'\nI can mark '+changes.length+' time '+(changes.length===1?'entry':'entries')+' '+label(billable)+
      '. '+(bulk?'This includes all matching uninvoiced entries, including approved weeks. ':'')+
      (ctx.shared?'Use the button below to confirm.':'Should I go ahead?');
    return save(ctx,{project,scope,billable,bulk,person:auth.id,target,question,
      entries:changes.map(t=>({id:t.id,stamp:stamp(t)}))});
  }
  async function save(ctx,review) {
    const code=randomBytes(6).toString('hex');
    const plan={...review,code,expires:now()+600000,thread:ctx.thread};
    if (!(await store.update(ctx.key,prev=>Number(prev?.ts)>=Number(ctx.ts) ? null : {...plan,ts:ctx.ts})).changed) return stale;
    ctx.code = code;
    return plan.question;
  }
  async function apply(ctx,plan) {
    if(plan.move)return moves.apply(ctx,plan);
    const {project,scope,billable,person,entries} = plan;
    const auth = await authorize(ctx,project,scope);
    if (auth.id!==person || (plan.bulk && !auth.siteAdmin)) return {text:unavailable};
    let verified=0, skipped=0, approved=0;
    async function change(entry) {
      const url = path(entry.id);
      const {timelog:t} = await get(url);
      if (!t || stamp(t)!==entry.stamp || t.projectId!==project || (!auth.admin && t.userId!==person) ||
          !editable(t) || t.isBillable===billable) {
        skipped++;
        return;
      }
      // Never retry an uncertain write. A fresh read is the receipt, even after a timeout.
      const conflict = await send('patch',url,{timelog:{isBillable:billable}}).then(()=>false,
        e=>e.response?.data?.errors?.some(error=>error.code==='TIME_APPROVAL_APPROVED'));
      const {timelog:after} = await get(url);
      if (after?.id===entry.id && after.projectId===project && after.userId===t.userId &&
          after.billable===billable && after.isBillable===billable) verified++;
      else if (conflict && after?.id===entry.id && after.isBillable!==billable) approved++;
    }
    if (plan.bulk) {
      // Teamwork's billing-only PUT is filter based. Only use it for an explicitly
      // reviewed whole project, never for selected entries or another actor's scope.
      const rows = await list(auth.base,project);
      if (!rows || scope!=='project' || !positive(project) || typeof billable!=='boolean' ||
          [...rows.values()].filter(t=>t.isBillable!==billable || t.billable!==billable).length!==entries.length ||
          entries.some(e=>!rows.has(e.id) || !editable(rows.get(e.id)) || stamp(rows.get(e.id))!==e.stamp))
        return {text:'The project changed since the review. Nothing changed on my side. Please request a new review.'};
      await send('put','/time_entries.json',{projectId:String(project),isBillable:billable,
        billableType:billable?'nonbillable':'billable',invoicedType:'noninvoiced'}).catch(()=>{});
      const after = await list(auth.base,project).catch(()=>null);
      verified = entries.filter(e=>{
        const t = after?.get(e.id);
        return t && t.userId===rows.get(e.id).userId && t.isBillable===billable && t.billable===billable;
      }).length;
    } else {
      for (let i=0;i<entries.length;i+=4) await Promise.allSettled(entries.slice(i,i+4).map(change));
    }
    const unknown = entries.length-skipped-verified-approved;
    const text = 'I verified '+verified+' of '+entries.length+' reviewed time entries as '+label(billable)+' on '+(plan.target||'the project')+'.'+
      (skipped?' I skipped '+skipped+' that changed or became restricted.':'')+
      (approved?' Teamwork blocked '+approved+' in approved timesheets. A site admin can request a whole-project billing change if appropriate.':'')+
      (unknown?' I couldn’t verify '+unknown+'. Please check Teamwork before retrying.':'');
    return {text,complete:verified===entries.length};
  }

  const context = (team,user,channel,ts) => ({team,user,channel,ts,shared:/^[CG]/.test(channel),
    key:keyFor('timebilling',[team,user,channel])});
  async function privateNotice(ctx,text,code) {
    const payload = {channel:ctx.channel,user:ctx.user,text};
    if (code) payload.blocks = [
      {type:'section',text:{type:'mrkdwn',text,verbatim:true}},
      {type:'actions',elements:[{type:'button',action_id:'nora_time_confirm',value:code,
        text:{type:'plain_text',text:'Confirm time changes'},style:'primary'}]}
    ];
    await slack('chat.postEphemeral',payload);
  }

  async function prepare(ctx,input,move) {
    const review = await preview(ctx,input,move).catch(()=>unavailable);
    if (!ctx.shared) return review;
    const code = ctx.code;
    try {
      await privateNotice(ctx,review,code);
      return code ? 'I sent you a private review here. Please confirm it before I change any time entries.' :
        'I sent the details privately here. No time entries changed.';
    } catch {
      return "I couldn't deliver a private review here. Please DM me the request. No changes were made.";
    }
  }

  async function confirm(ctx,code,cancel=false) {
    const claim = await store.update(ctx.key,p=>p && p.code===code && (p.thread||null)===(ctx.thread||null) && Number(ctx.ts)>Number(p.ts) && p.expires>now() ?
      {...p,code:null,claimed:ctx.ts} : null);
    if (!claim.changed) {
      if (!ctx.shared) return stale;
      await privateNotice(ctx,stale).catch(()=>{});
      return '';
    }
    if (cancel) return 'I’ll leave those time entries as they are.';
    const result = await apply(ctx,claim.value).catch(()=>({text:unavailable,complete:false}));
    if (!ctx.shared) return result.text;
    const delivered = await privateNotice(ctx,result.text).then(()=>true,()=>false);
    if (result.complete) return 'I verified the requested time changes in Teamwork.';
    return delivered ? "I couldn't verify every requested time change. I sent you a private breakdown here." :
      "I couldn't verify every change or deliver the private receipt. Please check Teamwork before retrying.";
  }

  async function inbound(event,source) {
    if (event.subtype || event.edited || event.files?.length || event.bot_id || event.app_id) return;
    const shared = event.type==='app_mention' && /^[CG]/.test(event.channel) &&
      [undefined,null,'channel','group'].includes(event.channel_type);
    const bot = botId?.();
    const mention = '<@'+bot+'>';
    if (shared) {
      if (!bot || !event.user || !source?.source_snapshot?.team_id || source.provider!=='slack' ||
          !attestation.audit(source).complete_chain_verified || !event.text?.includes(mention) ||
          attestation.hash(attestation.slackEventSnapshot({event}).event)!==attestation.hash(source.source_snapshot.event)) return;
    } else if (event.type!=='message' || !event.channel?.startsWith('D') || !signedActor(event,source)) return;
    const ctx = context(source.source_snapshot.team_id,event.user,event.channel,event.ts);
    // Only the original requester can consume this review in the originating conversation.
    const text = shared ? event.text.replace(mention,'') : event.text || '';
    ctx.links=[...new Set(Array.from(text.matchAll(/https:\/\/[\w.-]+\.teamwork\.com\/(?:app\/)?projects\/(\d+)\b/gi),m=>Number(m[1])))];
    const answer = decision(text);
    ctx.thread = shared ? null : event.thread_ts || null;
    if (answer?.kind === 'time') return answer.invalid ? stale : confirm(ctx,answer.code,answer.cancel);
    if (!shared && answer && !answer.kind) {
      const pending = await store.read(ctx.key).catch(()=>null);
      if (pending?.code && (pending.thread || null)===ctx.thread && await followsReview(event,pending,bot,history,thread))
        return confirm(ctx,pending.code,answer.cancel);
    }
    turns.set(source,ctx);
  }

  // Called only by the signed Slack action endpoint. Never accept a destination from the button value.
  async function button(payload) {
    const action = payload.actions?.[0], channel=payload.channel?.id, user=payload.user?.id, team=payload.team?.id;
    if (!team || !user || !/^[CG]/.test(channel) || !/^[a-f0-9]{12}$/.test(action?.value) ||
        action.action_id!=='nora_time_confirm' || !Number.isFinite(Number(action.action_ts))) return;
    const reply = await confirm(context(team,user,channel,action.action_ts),action.value);
    if (reply) await post({channel,user,team},reply);
  }

  function attach(defs,executors,source) {
    const ctx = turns.get(source);
    if (!ctx) return;
    defs.push(definition,moveTool);
    for(const tool of [definition,moveTool]) executors[tool.name] = async input => {
      ctx.pending ??= prepare(ctx,input,tool===moveTool);
      ctx.reply = await ctx.pending;
      return 'The server will deliver the exact review or access result. No time entries have been changed.';
    };
  }
  return {inbound,button,attach,review:source=>turns.get(source)?.reply};
}

module.exports = {timeBilling};
