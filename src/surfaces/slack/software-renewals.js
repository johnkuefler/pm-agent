'use strict';

const {randomBytes} = require('node:crypto');
const {keyFor} = require('../../runtime/collaboration-store');
const source = require('../../runtime/source-attestation');
const {renewalSheet,money} = require('../../integrations/renewal-sheet');

const actionId = 'nora_renewal_confirm';
const format = n => '$' + n.toFixed(2);
const help = 'Please name one active annual subscription and its exact new amount, for example “@Nora update ExampleApp annual cost to $120”.';

function proposed(text, record) {
  const amounts = text.match(/\$/g) || [];
  const exact = /\bto\s+\$((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?)(?:\s*(?:annually|per year|\/year))?[.!?]?$/i.exec(text);
  if (exact && amounts.length === 1) {
    const n = Number(exact[1].replaceAll(',',''));
    if (money(n)) return {next:n,basis:'your requested amount'};
  }
  // A reference to an earlier note is not an exact price. Offer the charge
  // as a candidate for human review, never treat it as an instruction.
  if (!amounts.length && !/\d/.test(text) && /\b(lower|reduce)\b/i.test(text) &&
      record.latest && record.latest < record.amount)
    return {next:record.latest,basis:'the latest posted charge, which may cover a different period'};
  return null;
}

function softwareRenewals({config,store,slack,post,botId,approved,mark,token,now=Date.now,book}) {
  if (!config) return {inbound:async()=>false,button:async()=>{}};
  const sheet = book || renewalSheet({id:config.id,sheetId:config.sheetId,tab:config.tab,token});
  const allowed = (team,channel,user) => team === config.team && channel === config.channel &&
    Boolean(team && /^[CG][A-Z0-9]+$/.test(channel) && user && approved(user) &&
      Array.isArray(config.editors) && config.editors.includes(user));
  const notice = (user,text,blocks) => slack('chat.postEphemeral',{channel:config.channel,user,text,...(blocks && {blocks})});
  const key = (user,code) => keyFor('renewal',[config.team,config.channel,user,code]);
  async function inbound(body,attestation) {
    const {event:e,team_id:team} = body;
    if (e?.type !== 'app_mention' || e.subtype || e.edited || e.bot_id || e.app_id || e.files?.length ||
        !allowed(team,e.channel,e.user) || !botId() || !e.text?.includes('<@'+botId()+'>') ||
        attestation?.provider !== 'slack' || !source.audit(attestation).complete_chain_verified ||
        source.hash(source.slackEventSnapshot(body)) !== attestation.source_content_commitment) return false;
    const text = e.text.replace('<@'+botId()+'>','').trim();
    if (/\b(?:do not|don't|don’t|never|cancel|monthly)\b/i.test(text) ||
        !/\b(update|set|change|lower|reduce|adjust)\b/i.test(text) ||
        !/\b(renewal|subscription|annual|annualized|spreadsheet)\b/i.test(text)) return false;
    const thread = e.thread_ts || e.ts;
    const seen = keyFor('renewalevent',[team,e.channel,e.ts]);
    if (!(await store.update(seen,v => v ? null : {expires:now()+86400000})).changed) return true;
    // An ephemeral review is invisible to the hourly missed-mention scan.
    mark(e.channel,thread);
    let record;
    try { record = await sheet.inspect(text); }
    catch {
      await notice(e.user,'I couldn’t read the <https://docs.google.com/spreadsheets/d/' + config.id +
        '/edit#gid=' + config.sheetId + '|software master spreadsheet>. Please check my Google Sheets access. No changes made.');
      return true;
    }
    const proposal = record && proposed(text,record);
    if (!proposal || record.amount === proposal.next || /\b(lower|reduce)\b/i.test(text) && proposal.next > record.amount) {
      await notice(e.user,record && record.amount === proposal?.next ? 'That amount is already in the annual column. No change needed.' : help);
      return true;
    }
    const code = randomBytes(16).toString('hex');
    await store.update(key(e.user,code),()=>({...record,...proposal,thread,ts:e.ts,expires:now()+600000}));
    const summary = config.tab + ', row ' + record.row + ' (' + record.name + '). Change the annual estimate from ' +
      format(record.amount) + ' to ' + format(proposal.next) + '? This uses ' + proposal.basis +
      '. Confirm only if this is the full annual amount. This changes the spreadsheet only.';
    await notice(e.user,summary,[{type:'section',text:{type:'plain_text',text:summary}},
      {type:'actions',elements:[{type:'button',action_id:actionId,value:code,
        text:{type:'plain_text',text:'Confirm annual estimate'}}]}]);
    return true;
  }
  async function button(payload) {
    const action = payload.actions?.[0], user = payload.user?.id, channel = payload.channel?.id;
    if (action?.action_id !== actionId || !/^[a-f0-9]{32}$/.test(action.value) ||
        !allowed(payload.team?.id,channel,user)) return;
    const claim = await store.update(key(user,action.value),v =>
      v && !v.claimed && v.expires > now() && Number(action.action_ts) > Number(v.ts) ? {...v,claimed:true} : null);
    if (!claim.changed) {
      if (claim.value && !claim.value.claimed && claim.value.expires <= now())
        await notice(user,'That review expired. Please tag me again for a fresh review.');
      return;
    }
    const review = claim.value;
    // Different editors can approve competing previews at the same time.
    // Serialize the fresh read, write and verification across replicas.
    const lock = keyFor('renewalwrite',[config.id,config.sheetId]);
    const lease = await store.update(lock,v=>v?.expires > now() ? null : {code:action.value,expires:now()+120000});
    if (!lease.changed) {
      await notice(user,'Another renewal is being updated. Please request a fresh review in a moment.');
      return;
    }
    let result;
    try { result = await sheet.apply(review).catch(()=>'unknown'); }
    finally { await store.update(lock,v=>v?.code === action.value ? {expires:1} : null); }
    await store.update(key(user,action.value),v=>v && {...v,result});
    if (result !== 'verified') {
      await notice(user,result === 'stale' ? 'The row changed. Please request another review. I did not edit it.' :
        'I couldn’t verify this update. Check the annual and annualized amounts before retrying.');
      return;
    }
    const receipt = await post({channel,user,team:config.team,thread:review.thread,replyThread:review.thread,inboundTs:review.ts},
      'I updated the annual amount in the software master spreadsheet, row ' + review.row +
      ', and verified that the annualized total matches.');
    if (!receipt?.ok) await notice(user,'The sheet update was verified. I couldn’t confirm delivery of the thread reply.');
  }
  return {inbound,button};
}
module.exports = {softwareRenewals,actionId};
