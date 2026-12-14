'use strict';

const {randomBytes} = require('node:crypto');
const {keyFor} = require('../../runtime/collaboration-store');
const {signedActor} = require('./drive-pdfs');

const definition = {
  name: 'teamwork_preview_time_billing',
  description: 'Prepare a private, read-only review of changing existing Teamwork time logs to billable or non-billable. Use project for everyone on one project only when explicitly requested, mine for all of the sender\'s entries there, or entries for specific time log IDs. Never broaden a filtered request. Ask for specific IDs for unsupported filters. Never use task IDs as log IDs. The server supplies the review and handles separate confirmation. Do not use any other tool for this change.',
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

function timeBilling({access,store,get,send,financial,now=Date.now}) {
  const turns = new WeakMap();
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
    return {id,admin,base};
  }

  async function preview(ctx,input) {
    const {project_id:project,scope,billable,entry_ids:ids=[]} = input;
    if (!positive(project) || !['mine','project','entries'].includes(scope) || typeof billable!=='boolean' ||
        !Array.isArray(ids) || (scope==='entries')!==Boolean(ids.length) || !ids.every(positive) ||
        ids.length>100 || new Set(ids).size!==ids.length ||
        Object.keys(input).some(k=>!Object.hasOwn(definition.input_schema.properties,k)))
      return 'I need one project and an exact scope. For a subset, give me the time entry IDs.';
    const auth = await authorize(ctx,project,scope);
    const {project:info} = await get(auth.base+'.json');
    if (info?.id!==project || info.status!=='active') return unavailable;
    const logs = new Map();
    for (let page=1; page<=40; page++) {
      const {timelogs,meta} = await get(auth.base+'/time.json?pageSize=250&page='+page);
      const m = meta?.page;
      if (!Array.isArray(timelogs) || m?.pageOffset!==page-1 || typeof m.hasMore!=='boolean') return unavailable;
      for (const t of timelogs) {
        if (!positive(t.id) || t.projectId!==project || !positive(t.userId) || logs.has(t.id)) return unavailable;
        logs.set(t.id,t);
      }
      if (!m.hasMore) {
        if (m.count!==logs.size) return unavailable;
        break;
      }
      if (page===40 || !timelogs.length) return unavailable;
    }
    const chosen = scope==='entries' ? ids.map(id=>logs.get(id)) :
      [...logs.values()].filter(t=>scope==='project' || t.userId===auth.id);
    if (chosen.some(t=>!t || (!auth.admin && t.userId!==auth.id))) return unavailable;
    const already = chosen.filter(t=>t.isBillable===billable && t.billable===billable).length;
    const changes = chosen.filter(t=>editable(t) && t.isBillable!==billable);
    const skipped = chosen.length-already-changes.length;
    const title = String(info.name||'').replace(/\u2014/g,'-').replace(/[<>@*_~`\r\n]/g,' ').slice(0,100);
    const target = (title && !financial(title) ? title+' ' : '')+'(project '+project+')';
    const range = scope==='project' ? 'Everyone, all dates' : scope==='mine' ? 'Only your entries, all dates' : 'Entry IDs '+ids.join(', ');
    const summary = target+'\n'+range+'. '+already+' already '+label(billable)+'. '+skipped+' protected or unverifiable.';
    if (!changes.length) return summary+' No changes needed or available.';
    if (changes.length>100) return summary+' I found '+changes.length+' changes. Send up to 100 time entry IDs per review.';
    const code = randomBytes(6).toString('hex');
    const plan = {project,scope,billable,person:auth.id,code,expires:now()+600000,
      entries:changes.map(t=>({id:t.id,stamp:stamp(t)}))};
    if (!(await store.update(ctx.key,prev=>Number(prev?.ts)>=Number(ctx.ts) ? null : {...plan,ts:ctx.ts})).changed) return stale;
    return summary+'\nI can mark '+changes.length+' time '+(changes.length===1?'entry':'entries')+' '+label(billable)+
      '. No changes yet. To apply just this review, reply in this DM within 10 minutes with `Confirm time '+code+'`.';
  }
  async function apply(ctx,plan) {
    const {project,scope,billable,person,entries} = plan;
    const auth = await authorize(ctx,project,scope);
    if (auth.id!==person) return unavailable;
    let verified=0, skipped=0;
    async function change(entry) {
      const url = path(entry.id);
      const {timelog:t} = await get(url);
      if (!t || stamp(t)!==entry.stamp || t.projectId!==project || (!auth.admin && t.userId!==person) ||
          !editable(t) || t.isBillable===billable) {
        skipped++;
        return;
      }
      // Never retry an uncertain write. A fresh read is the receipt, even after a timeout.
      await send('patch',url,{timelog:{isBillable:billable}}).catch(()=>{});
      const {timelog:after} = await get(url);
      if (after?.id===entry.id && after.projectId===project && after.userId===t.userId &&
          after.billable===billable && after.isBillable===billable) verified++;
    }
    for (let i=0;i<entries.length;i+=4) {
      await Promise.allSettled(entries.slice(i,i+4).map(change));
    }
    const unknown = entries.length-skipped-verified;
    return 'I verified '+verified+' of '+entries.length+' reviewed time entries as '+label(billable)+' on project '+project+'.'+
      (skipped?' I skipped '+skipped+' that changed or became restricted.':'')+
      (unknown?' I couldn’t verify '+unknown+'. Please check Teamwork before retrying.':'');
  }

  async function inbound(event,source) {
    if (event.type!=='message' || event.subtype || event.files?.length || !event.channel?.startsWith('D') ||
        !signedActor(event,source)) return;
    const {team_id:team} = source.source_snapshot;
    const {user,channel} = event;
    const ctx = {team,user,ts:event.ts,key:keyFor('timebilling',[team,user,channel])};
    // Only the signed DM can confirm. The model never receives a write capability.
    const match = /^Confirm time ([0-9a-f]{12})$/.exec((event.text || '').trim());
    if (!match) {
      turns.set(source,ctx);
      return;
    }
    try {
      const claim = await store.update(ctx.key,p=>p && p.code===match[1] && Number(event.ts)>Number(p.ts) && p.expires>now() ?
        {...p,code:null,claimed:event.ts} : null);
      if (!claim.changed) return stale;
      return await apply(ctx,claim.value);
    } catch { return unavailable; }
  }

  function attach(defs,executors,source) {
    const ctx = turns.get(source);
    if (!ctx) return;
    defs.push(definition);
    executors[definition.name] = async input => {
      ctx.pending ??= preview(ctx,input).catch(()=>unavailable);
      ctx.reply = await ctx.pending;
      return 'The server will deliver the exact review or access result. No time entries have been changed.';
    };
  }
  return {inbound,attach,review:source=>turns.get(source)?.reply};
}

module.exports = {timeBilling};
