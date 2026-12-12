'use strict';

const preparation=require('./client-prep');
const {signedActor}=require('./drive-pdfs');
const {keyFor}=require('../../runtime/collaboration-store');
const {hash}=require('../../runtime/source-attestation');
const {agencyCalendar,getDatePartsInTz,tzDateToUtc,SCHEDULE_TZ}=require('../../lib/scheduling');
const {detectClaims}=require('../../runtime/execution-claim-guard');
const {norm}=require('../../runtime/brain/agency-directory');
const {selected,fingerprint,summarize}=require('../../runtime/brain/agency-summary');
const {isBrief,isMove,isBrowser}=require('./job-outcome');
const {isVideo}=require('./video-note');
const {fetchSlackChannelHistory}=require('./web-api');

function intent(text) {
  if(typeof text!=='string' || text.length>1200)return null;
  const q=text.trim().replace(/^(?:hey )?nora[ ,]+/i,'').replace(/[?.! ]+$/,'');
  if(/^(?:what (?:are you (?:working on|doing|tracking) for me|do you (?:still )?owe me|did you promise me)|what['’]?s (?:still )?pending (?:with you|for me)|(?:show|list|check) my (?:nora )?(?:assignments|background jobs|pending requests))$/i.test(q))return {status:true};
  const request=/^(?:(?:can|could|would) you )?(?:please )?(?:(?:put together|prepare|pull together|give me|build|run|make|create) )?(?:a |my |an? )?(?:(?:background|portfolio|cross-client|client|combined|risk|project|status) )*(brief(?:ing)?|update|report|rundown|roundup) (?:on|for|across) (.+)$/i.exec(q);
  if(!request)return null;
  const [clients,...rest]=request[2].split(/:(?!\d\d)/);
  const question=rest.join(':').trim();
  if(question.length>500 || /[<>@]|https?:|password|token|secret|passcode/i.test(question))return null;
  const deadline=/ by (\d{4}-\d\d-\d\d)(?: (?:at )?(\d\d?):(\d\d)(?: CT)?)?$/i.exec(clients);
  let due;
  if(deadline) {
    const [,date,h='23',m='59']=deadline;
    const at=tzDateToUtc(...date.split('-').map(Number),Number(h),Number(m),SCHEDULE_TZ);
    if(!Number.isFinite(+at) || agencyCalendar(at).today!==date || +h>23 || +m>59)return {invalid:true};
    const local=getDatePartsInTz(at,SCHEDULE_TZ);
    if(local.hour!==+h || local.minute!==+m)return {invalid:true};
    due=at.toISOString();
  }
  const names=clients.slice(0,deadline?.index).trim().split(/\s*(?:,\s*(?:and\s+)?|\s+and\s+|\s+\+\s+)\s*/i);
  if(names.length<2 && !/\b(?:background|portfolio|cross-client)\b/i.test(q))return null;
  return {names,due,question:question || (/\brisk\b/i.test(q)?'Which concrete blockers are documented? Name the evidence. Do not infer a risk from a deadline.':'')};
}

function describe(row) {
  const label=isBrowser(row)?'Browser task':isBrief(row)?'Client briefing':isMove(row)?'Teamwork move':isVideo(row)?'Video draft':'Background request';
  const state=row.delivery?.state;
  const status=['queued','running'].includes(row.status)?row.status:
    row.status==='interrupted'?'interrupted, outcome unknown':row.status==='failed'?'could not verify completion':
    state==='delivered'?'result delivered':state==='ready'||state==='retry'?'result awaiting delivery':
    state==='withheld'?'result withheld':'delivery unconfirmed';
  const deadline=row.due?' requested by '+new Date(row.due).toLocaleString('en-US',{timeZone:'America/Chicago'})+' CT,':'';
  return label+' ('+new Date(row.created_at).toLocaleString('en-US',{timeZone:'America/Chicago',month:'short',day:'numeric',hour:'numeric',minute:'2-digit'})+' CT),'+deadline+' '+status;
}

// No second task store. Show only metadata from this verified requester's
// DM and their confirmed Zoom instructions, never a transcript or job args.
async function statusFor(db,o) {
  const {rows}=await db.q("SELECT status,connection_id,tool_name,delivery,created_at,origin->>'due_at' AS due FROM "+db.DB_SCHEMA+".jobs "+
    "WHERE origin->>'team'=$1 AND origin->>'requester'=$2 AND origin->>'channel'=$3 AND origin ? 'request_ts' "+
    "AND created_at>now()-interval '7 days' ORDER BY (status IN ('queued','running')) DESC,created_at DESC LIMIT 6",
    [o.team,o.requester,o.channel]);
  const tasks=await db.q("SELECT value->>'state' AS state,value->>'delivery' AS delivery,value#>>'{args,due_date}' AS due "+
    "FROM "+db.DB_SCHEMA+".app_state WHERE key LIKE 'collab:spokendraft:%' AND value->>'team'=$1 AND value->>'user'=$2 "+
    "AND (value->>'expires')::bigint>$3 AND value->>'state' IN ('queued','writing','created','verified','uncertain','needs_review','denied') "+
    "ORDER BY updated_at DESC LIMIT 4",[o.team,o.requester,Date.now()]);
  const lines=rows.map(describe);
  for(const t of tasks.rows) {
    const state={queued:'queued for after the call',writing:'in progress',created:'checking the result',verified:'verified'}[t.state] || 'needs review';
    lines.push('Zoom task'+(/^\d{4}-\d\d-\d\d$/.test(t.due)?' (due '+t.due+')':'')+', '+state+
      (t.delivery && t.delivery!=='delivered'?', receipt not confirmed':''));
  }
  return lines.length?'Recent work for you\n• '+lines.join('\n• '):'I found no recent background work in this DM or confirmed post-call requests.';
}

function assignments({db,store,prep,bind,authorized,agency,queue,financial,enabled,synthesize=summarize,history=fetchSlackChannelHistory,clock=Date.now}) {
  async function handle(e,source,forced=false) {
    if(e.type!=='message'||e.channel_type!=='im'||e.subtype||e.files?.length||e.thread_ts||!e.text||!/^D[A-Z0-9]+$/.test(e.channel))return null;
    const request=prep&&preparation.request(e.text,forced)||(!forced&&intent(e.text));
    if(!request || !signedActor(e,source) || financial(e.text))return null;
    try {
      const o=await bind({kind:'slack',channel:e.channel,requester:e.user,thread_ts:null},source);
      const key=keyFor('assignment',[o.team,e.channel,e.ts]);
      const claim=await store.update(key,r=>r?null:{expires:clock()+86400000});
      if(!claim.changed)return '';
      if(request.status){
        const status=await statusFor(db,o);
        return await authorized(o)?status:'I couldn’t verify access to your requests.';
      }
      if(request.invalid || (request.due && Date.parse(request.due)<=clock()))return 'Please give me a future date in YYYY-MM-DD format. You can add a 24-hour Central time.';
      if(!enabled())return 'Client briefings are unavailable right now.';
      if(request.names?.length>5)return 'Which five clients should I start with?';
      await agency.warm();
      const directory=agency.clients();
      if(request.prep){
        const client=preparation.clientFor(request.question,directory);
        if(!client)return 'Which client should I prepare for? Please include their full name so I can check the right records.';
        await queue({connectionId:'native-nora-brief',toolName:'portfolio_brief',label:'meeting prep',origin:o,
          args:{ids:[client.id],digest:hash(e.text),prep:true}});
        return 'I’ll check the project and any meeting notes I can verify for you, then send one brief here.';
      }
      const exact=name=>directory.filter(c=>c.aliases.some(alias=>norm(alias)===norm(name)));
      const whole=exact(request.names.join(' and '));
      const clients=whole.length ? [whole] : request.names.map(exact);
      if(clients.some(list=>list.length!==1))return 'I couldn’t match every client. Please use the full client names separated by commas.';
      const ids=[...new Set(clients.map(([c])=>c.id))];
      await queue({connectionId:'native-nora-brief',toolName:'portfolio_brief',label:'client briefing',origin:{...o,due_at:request.due},
        args:{ids,digest:hash(e.text)}});
      return 'I’m checking the latest briefs for '+ids.length+(ids.length===1?' client':' clients')+'. I’ll bring the results back here in one message.';
    }catch{return 'I couldn’t verify the request or its status. Please check your pending requests before retrying.';}
  }

  async function current(job) {
    const {origin:o,args}=job;
    if(!enabled() || !/^\d+\.\d+$/.test(o.request_ts) || !/^D[A-Z0-9]+$/.test(o.channel) || o.thread_ts!==null || !args?.ids?.length || args.ids.length>5 ||
      Math.abs(clock()-Number(o.request_ts)*1000)>3600000 || !await authorized(o))return false;
    const m=(await history(o.channel,o.request_ts,1))?.[0];
    return m?.ts===o.request_ts && !m.edited && !m.subtype && !m.bot_id && m.user===o.requester && hash(m.text)===args.digest && !m.app_id && !m.thread_ts && !m.files?.length && !financial(m.text) && (args.prep?preparation.request(m.text,true):intent(m.text));
  }

  async function execute(job) {
    const request=await current(job);
    if(!request)throw Error('Assignment changed');
    const signal=AbortSignal.timeout(90000);
    await agency.warm();
    if(job.args.prep){
      try{return await prep.execute(job,request,signal);}catch{throw Error('Meeting preparation unavailable');}
    }
    const parts=[],inputs=[];
    for(const id of job.args.ids) {
      signal.throwIfAborted();
      const client=agency.clients().find(c=>c.id===id);
      const brief=client && await agency.read(id);
      const pages=selected(brief?.sections || []);
      let summary=brief?.summary;
      if(request.question && pages.length && fingerprint(pages)===brief.hash) {
        try {summary=await synthesize(client.name,pages,financial,signal,request.question);}
        catch {summary=null;}
      }
      if(!client || !summary?.text || !summary.refs?.length || fingerprint(pages)!==brief.hash ||
        detectClaims(summary.text,request.question).length ||
        financial(client.name+' '+summary.text) || /[<>]|https?:\/\/|@(here|channel|everyone)\b/i.test(summary.text+client.name)) {
        parts.push('I couldn’t verify a current brief for client '+(parts.length+1)+'.');continue;
      }
      const sources=summary.refs.map(i=>pages[i]);
      if(sources.some(p=>!p || !/^https:\/\/[^\s<>|]+$/.test(p.url) || financial(p.url)))throw Error('Invalid source');
      inputs.push({id,hash:brief.hash,updated:brief.updated});
      const links=[...new Set(sources.map(p=>p.url))].slice(0,3);
      parts.push('*'+client.name+'* ('+new Date(brief.updated).toLocaleString('en-US',{timeZone:'America/Chicago',month:'short',day:'numeric',hour:'numeric',minute:'2-digit'})+' CT)'+(brief.failures||brief.summary?.extractive?' (partial coverage)':'')+'\n'+summary.text+'\n'+links.join(' '));
    }
    const text='From the latest available client snapshots\n\n'+parts.join('\n\n');
    if(!inputs.length || text.length>11000 || financial(text))throw Error('No safe briefing');
    return {text,inputs};
  }

  async function validate(job) {
    if(!isBrief(job))return true;
    if(!await current(job))return false;
    if(job.status!=='done')return true;
    await agency.warm();
    if(!job.result?.inputs?.length)return false;
    if(job.args.prep)return Boolean(prep)&&prep.validate(job);
    for(const input of job.result.inputs) {
      const b=await agency.read(input.id);
      if(!b || b.updated<input.updated || fingerprint(selected(b.sections))!==input.hash)return false;
    }
    return true;
  }
  return {handle,execute,validate};
}
module.exports={assignments,intent,statusFor,describe};
