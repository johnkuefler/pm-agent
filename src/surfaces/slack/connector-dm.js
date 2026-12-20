'use strict';
const {audit,hash}=require('../../runtime/source-attestation');
const {keyFor}=require('../../runtime/collaboration-store');
const routing=require('./turn');

// Slack attributes user-authored MCP messages to both a user and an app.
// Keep the app ID intact: these can never satisfy signedActor for a write.
const admitted=new WeakMap();
const actor=event=>admitted.get(event);
async function authorize(body,source,{store,access},now=Date.now()){
  const e=body.event,s=source?.source_snapshot,v=s?.event;
  if(!e?.app_id || !e.user || !body.team_id || e.bot_id || e.edited || e.subtype || e.thread_ts ||
    e.type!=='message' || e.channel_type!=='im' || !/^D[A-Z0-9]+$/.test(e.channel) ||
    e.files?.length || e.file_ids?.length || !e.text || source?.provider!=='slack' ||
    !audit(source).complete_chain_verified || s.team_id!==body.team_id ||
    v.channel_type!=='im' || v.channel!==e.channel || v.user!==e.user || v.app_id!==e.app_id ||
    v.ts!==e.ts || v.bot_id || v.subtype || v.thread_ts || v.file_ids.length || v.type!=='message' ||
    v.text_sha256!==hash(e.text))return;
  const binding=keyFor('connectordm',[s.team_id,e.user,e.channel,e.app_id]);
  const grant=await store.read(binding);
  if(!(grant?.expires>now && grant.since<=Number(e.ts)*1000) || !await access.staff([e.user],s.team_id))return;
  const last=e.blocks?.at(-1);
  const footer=last?.type==='context' && last.block_id==='mcp_attribution_footer' && last.elements?.[0]?.text;
  const text=footer && e.text.endsWith(footer)?e.text.slice(0,-footer.length).trim():e.text.trim();
  if(!text)return;
  const event=Object.freeze({...e,text});
  admitted.set(event,s.team_id+'/'+e.user);
  return event;
}

async function respond(body,source,{conversations,briefs,social,db,store,post,financial}){
  const e=body.event,team=body.team_id;
  if(!actor(e) || actor(e)!==team+'/'+e.user)return;
  const origin={team,user:e.user,channel:e.channel,inboundTs:e.ts,direct:true};
  const claim=await store.update(keyFor('connectorrequest',[team,e.channel,e.ts]),r=>r?null:{expires:Date.now()+86400000});
  if(!claim.changed)return;
  if(financial(e.text))return post(origin,'Please ask me directly in Slack so I can check access for that request.');
  const history=await conversations.routingHistory(e,source,[],0,0);
  const decision=await routing.classify(e,source,social,e.text,{},history);
  if(decision?.quiet)return 'quiet';
  if(decision?.route==='commitments'){
    const status=await require('./assignments').statusFor(db,{...origin,requester:e.user});
    return post(origin,status);
  }
  if(!['brief','history','knowledge','followup','general','local_date'].includes(decision?.route))
    return post(origin,'I can answer questions here. For actions or approvals, message me directly in Slack.');
  if(await briefs.inbound(body,source))return;
  if(!await conversations.inbound(body,source,false,decision))
    return post(origin,'I couldn’t verify a source for that here. Can you ask me directly in Slack?');
}
module.exports={authorize,actor,respond};
