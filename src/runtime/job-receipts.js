'use strict';

const {hash} = require('./source-attestation');

// Tool call IDs change on regeneration. Scope the idempotency key to the actual
// signed request and operation. A subsequent intentional request has a new ts.
function requestJobId(origin,connection,tool,args) {
  return 'job-'+hash([origin.team,origin.channel,origin.requester,origin.request_ts,connection,tool,args || {}]);
}

function jobReceipts({db,dispatch,render,validate,reconcile,now=Date.now}) {
  const table=db.DB_SCHEMA+'.jobs';
  async function deliver(id) {
    // Persist send intent first. A crash after intent needs reconciliation,
    // even if Slack never returned a timestamp. Never re-run the tool.
    const {rows:[job]}=await db.q("UPDATE "+table+" SET delivery=jsonb_build_object("+
      "'state','sending','at',$2::bigint,'receiptId',$3::text,'attempt',coalesce((delivery->>'attempt')::int,0)+1) "+
      "WHERE id=$1 AND delivery->>'state' IN ('ready','retry') AND finished_at > now()-interval '2 hours' "+
      "AND coalesce((delivery->>'after')::bigint,0)<=$2 RETURNING *",[id,now(),require('node:crypto').randomUUID()]);
    if(!job)return;
    const {attempt}=job.delivery;
    let receipt;
    try {
      const rendered=render(job);
      if(rendered.file)receipt={state:'delivered',file:rendered.file};
      else if(validate && !await validate(job))receipt={state:'withheld'};
      else receipt=await dispatch(job,rendered.text);
    }catch{receipt={state:'unconfirmed'};}
    if(receipt.state==='retry')receipt=attempt<3 ? {state:'retry',after:now()+60000*attempt} : {state:'failed'};
    await db.q('UPDATE '+table+" SET delivery=$2::jsonb WHERE id=$1 AND delivery->>'state'='sending'",
      [id,JSON.stringify({...receipt,attempt,at:now(),...(receipt.state==='unconfirmed' && {receiptId:job.delivery.receiptId})})]);
    return receipt.state;
  }
  async function recover(signal) {
    const {rows}=await db.q("SELECT id FROM "+table+" WHERE delivery->>'state' IN ('ready','retry') "+
      "AND finished_at > now()-interval '2 hours' AND coalesce((delivery->>'after')::bigint,0)<=$1 ORDER BY finished_at LIMIT 4",[now()]);
    for(const {id} of rows) {
      signal?.throwIfAborted();
      await deliver(id);
    }
    if(!reconcile)return;
    // Only check uncertain DM receipts once, including a restart between
    // Slack accepting the post and this worker saving the timestamp.
    const {rows:pending}=await db.q("SELECT id,origin,delivery FROM "+table+
      " WHERE delivery->>'state' IN ('sending','unconfirmed') AND delivery ? 'receiptId' AND origin->>'channel' LIKE 'D%'"+
      " AND finished_at > now()-interval '2 hours' AND (delivery->>'at')::bigint<$1 ORDER BY finished_at LIMIT 2",[now()-120000]);
    for(const job of pending){
      signal?.throwIfAborted();
      const ts=await reconcile(job,signal);
      signal?.throwIfAborted();
      await db.q("UPDATE "+table+" SET delivery=$2::jsonb WHERE id=$1 AND delivery=$3::jsonb",
        [job.id,JSON.stringify({state:ts?'delivered':'unconfirmed',ts,attempt:job.delivery.attempt,at:now()}),JSON.stringify(job.delivery)]);
    }
  }
  return {deliver,recover};
}

module.exports={requestJobId,jobReceipts};
