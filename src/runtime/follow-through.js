'use strict';

// Reconcile existing records in the quality pass. A missing receipt can
// justify investigation, never a second write, an inferred promise or a DM.
function followThrough(rows,lookups,jobs,tasks,now) {
  const slack={unanswered:0,stalled:0,failed:0,unconfirmed:0,unverified:0};
  const work={open:0,late:0,failed:0,delivered:0,unconfirmed:0,withheld:0};
  const zoom={stalledLookups:0,open:0,needsReview:0,missingReceipt:0};
  for(const r of rows) {
    const state=r.handling_status;
    if(state==='failed'||state==='error_message_delivered')slack.failed++;
    else if(state==='unconfirmed')slack.unconfirmed++;
    else if(state==='handled_without_receipt')slack.unverified++;
    else if(!r.responded_at && now-Date.parse(r.received_at)>120000){
      if(state==='received' && (r.channel_type==='im'||r.metadata?.event_type==='app_mention'||r.metadata?.directed))slack.unanswered++;
      if(state==='processing'||state==='processing_file')slack.stalled++;
    }
  }
  for(const job of jobs) {
    const state=job.delivery?.state;
    if(['failed','interrupted'].includes(job.status))work.failed++;
    if(state==='delivered')work.delivered++;
    else if(state==='withheld')work.withheld++;
    else if(['unconfirmed','failed'].includes(state)||state==='sending' && now-job.delivery.at>120000)work.unconfirmed++;
    else if(state || ['queued','running'].includes(job.status)){
      work.open++;
      if(job.origin?.due_at ? now>Date.parse(job.origin.due_at) : now-Date.parse(job.created_at)>10*60000)work.late++;
    }
  }
  for(const l of lookups)if(l.status==='started' && now-l.started>60000)zoom.stalledLookups++;
  for(const t of tasks) {
    if(['queued','writing','created'].includes(t.state))zoom.open++;
    if(['denied','needs_review','uncertain'].includes(t.state))zoom.needsReview++;
    if(['failed','unconfirmed'].includes(t.delivery) || t.notice && now-t.resolvedAt>300000)zoom.missingReceipt++;
  }
  return {slack,work,zoom};
}
module.exports={followThrough};
