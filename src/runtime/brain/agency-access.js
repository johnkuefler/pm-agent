'use strict';
const {createHash,randomBytes}=require('node:crypto');
const axios=require('axios');
const {keyFor}=require('../collaboration-store');
const {teamworkPages}=require('./agency-directory');
const digest=s=>createHash('sha256').update(s).digest('hex');
const accountKey=z=>keyFor('zoomidentity',z);

function agencyAccess({db,store,slack,twGet,now=Date.now}) {
  const roster=()=>db.getState('agency-staff-directory');
  async function staff(ids,team) {
    if(!ids.length || ids.length>200)return false;
    const bindings=await roster();if(!bindings || team!==bindings.workspace)return false;
    const {rows}=await teamworkPages(twGet,'/projects/api/v3/people.json','people');
    const people=new Map(rows.filter(p=>p.inOwnerCompany && !p.deleted && !p.isClientUser && !p.isServiceAccount &&
      typeof p.email==='string' && p.email.toLowerCase().endsWith('@limelightmarketing.com')).map(p=>[digest(p.email.toLowerCase().trim()),p]));
    for(let i=0;i<ids.length;i+=5) {
      const checks=await Promise.all(ids.slice(i,i+5).map(async id=>{
        const {user:u}=await slack('users.info',{user:id},'get');
        if(!u || u.id!==id || u.team_id!==team || u.deleted || u.is_bot || u.is_app_user || u.is_restricted || u.is_ultra_restricted || !u.is_email_confirmed)return false;
        if(u.profile?.email) return people.has(digest(u.profile.email.trim().toLowerCase()));
        const entry=bindings.ids[id];
        return Boolean(entry && u.updated===entry.updated && people.get(entry.hash)?.id===entry.person);
      }));
      if(checks.includes(false))return false;
    }
    return true;
  }
  async function slackAudience(origin,bot) {
    if(origin.direct)return await staff([origin.user],origin.team)?[origin.user]:[];
    const {channel}=await slack('conversations.info',{channel:origin.channel},'get');
    if(channel?.id!==origin.channel || !channel.is_private || channel.is_shared || channel.is_ext_shared || channel.is_org_shared || channel.is_archived)return [];
    const members=[];let cursor='';
    do {
      const page=await slack('conversations.members',{channel:origin.channel,limit:200,...cursor&&{cursor}},'get');
      if(!Array.isArray(page.members)) return [];
      members.push(...page.members.filter(id=>id!==bot));
      cursor=page.response_metadata?.next_cursor || '';
      if(members.length>200)return [];
    } while(cursor);
    if(!members.includes(origin.user))return [];
    return await staff(members,origin.team)?members.sort():[];
  }
  async function issueZoom(bot,participant) {
    const zoom=participant?.extra_data?.zoom;
    if(!zoom?.conf_user_id || zoom.guest || participant.id==null || !/^[\w-]+$/.test(bot))return;
    const token=randomBytes(16).toString('hex');
    await store.update(keyFor('agencycode',token),()=>({account:zoom.conf_user_id,expires:now()+300000}));
    await axios.post('https://'+process.env.RECALL_REGION+'.recall.ai/api/v1/bot/'+bot+'/send_chat_message/',{
      to:String(participant.id),message:'To link this signed-in Zoom account, send this to Nora in your private Slack DM within five minutes: link Zoom '+token
    },{headers:{Authorization:'Token '+process.env.RECALL_API_KEY},timeout:5000});
  }
  async function redeem(token,origin) {
    if(!origin.direct || !await staff([origin.user],origin.team))return false;
    const used=await store.update(keyFor('agencycode',token),v=>v?.account && !v.used && v.expires>now()?{...v,used:true}:null);
    if(!used.changed)return false;
    const link=await store.update(accountKey(used.value.account),v=>v && v.user!==origin.user?null:{user:origin.user,team:origin.team});
    return link.changed;
  }
  async function accounts(ids,team) {
    if(!ids.length || ids.some(id=>!id))return [];
    const links=await Promise.all(ids.map(id=>store.read(accountKey(id))));
    if(links.some(l=>!l || l.team!==team))return [];
    const users=[...new Set(links.map(l=>l.user))].sort();
    return await staff(users,team)?users:[];
  }
  async function calendarAttendee(user,team) {
    if(!await staff([user],team))return null;
    const {user:profile}=await slack('users.info',{user},'get');
    if(profile?.id!==user || profile.team_id!==team || profile.deleted || !profile.is_email_confirmed)return null;
    const entry=(await roster())?.ids?.[user];
    return profile.profile?.email ? digest(profile.profile.email.toLowerCase().trim()) :
      entry && entry.updated===profile.updated ? entry.hash : null;
  }
  const calendarGuests = (query,team) => require('../../integrations/calendar-guests').calendarGuests({query,team,twGet,slack,roster});
  return {staff,slackAudience,calendarAttendee,calendarGuests,issueZoom,redeem,accounts,accountKey};
}
module.exports={agencyAccess,accountKey};
