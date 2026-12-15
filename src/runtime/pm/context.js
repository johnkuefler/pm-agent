'use strict';
const {check,id,hash,label}=require('./teamwork');

async function room(c,{slack,botId}) {
  const {channel:b}=await slack('conversations.info',{channel:c.channel},'get');
  check(b?.id===c.channel && b.name===c.channelName && b.is_member===true &&
    b.is_shared===false && !b.is_ext_shared && !b.is_org_shared && !b.is_archived &&
    (b.is_private===true||b.is_private===false&&c.broadcast),'channel_scope');
  const auth=await slack('auth.test',{},'get');
  check(auth.team_id===c.team&&auth.user_id&&(!botId()||auth.user_id===botId()),'workspace');
  return {...b,bot:auth.user_id};
}
// This context stays in the sponsor lane, even for a workspace-visible conversation.
async function sources(c,deps,signal) {
  const {agency,history,financial,slack,botId}=deps;
  const rows=[],gaps=[];
  function add(kind,key,text,revision) {
    if(!text?.trim()||financial(text))return;
    rows.push({id:kind+'-'+hash(key).slice(0,16),text:label(text,2400),revision});
  }
  if(c.channel)try{
    const {bot}=await room(c,deps);
    const page=await slack('conversations.members',{channel:c.channel,limit:200},'get');
    check(page.members?.includes(c.sponsor),'channel_scope');
    const {messages}=await slack('conversations.history',{channel:c.channel,limit:35},'get');
    for(const m of messages)if(m.user&&m.user!==bot&&!m.subtype&&!m.bot_id&&!m.app_id)
      add('channel',m.ts,m.text,m.edited?.ts||m.ts);
  }catch{gaps.push('channel');}
  if(agency)try {
    await agency.warm();
    const clients=agency.clients().filter(x=>x.projects.some(p=>id(p)===c.project));
    const brief=clients.length===1&&await agency.read(clients[0].id);
    if(!brief)gaps.push('brief');
    else {
      for(const s of brief.sections.filter(s=>['wiki','fleet'].includes(s.type)).slice(0,8))
        add(s.type,[s.key,s.url],s.text);
      const pages=await history.pages(brief.meetings,[c.sponsor],signal,4,{prep:true});
      for(const m of pages)add('meeting',m.key,[...(m.followUps||[]).map(v=>v.quote),m.text].join(' '),m.revision);
    }
  }catch{gaps.push('brief');}
  if(c.delivery?.meetings&&history)try{
    const pages=await require('./sessions').discussions(c,deps,signal);
    for(const m of pages)add('meeting-pm',m.key,['Task '+m.task,...(m.followUps||[]).map(v=>v.quote),m.text].join(' '),m.revision);
  }catch{gaps.push('working_session');}
  signal?.throwIfAborted();
  return {rows:rows.sort((a,b)=>a.id.localeCompare(b.id)),gaps};
}
module.exports={sources,room};
