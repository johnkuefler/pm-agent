'use strict';
const {randomBytes}=require('node:crypto');
const axios=require('axios');
const {keyFor}=require('../collaboration-store');
const {staffDirectory,verifiedMember,fullMember,emailHash}=require('../../integrations/staff-directory');
const accountKey=z=>keyFor('zoomidentity',z);

function agencyAccess({db,store,slack,twGet,now=Date.now}) {
  const roster=()=>db.getState('agency-staff-directory');
  async function verifiedStaff(ids,team) {
    if (!ids.length || ids.length>200 || !team) return null;
    const bindings=await roster();
    if (bindings?.workspace!==team) return null;
    const people=await staffDirectory(twGet);
    const members=[];
    for (let i=0;i<ids.length;i+=5) {
      const batch=await Promise.all(ids.slice(i,i+5).map(async id=>{
        const {user}=await slack('users.info',{user:id},'get');
        return verifiedMember(user,id,team,bindings,people);
      }));
      if (batch.includes(null)) return null;
      members.push(...batch);
    }
    return members;
  }
  async function staff(ids,team) {
    return Boolean(await verifiedStaff(ids,team));
  }
  // This narrower check never issues a staff identity or grants access to another service.
  async function guideMember(id,team,domain) {
    const {user}=await slack('users.info',{user:id},'get');
    if(!fullMember(user,id,team) || user.deleted!==false || user.is_bot!==false ||
      user.is_restricted!==false || user.is_ultra_restricted!==false || typeof domain!=='string' || !domain)return false;
    const email=user.profile?.email;
    return typeof email==='string' && /^[^@\s]+@[^@\s]+$/.test(email) &&
      email.split('@')[1].toLowerCase()===domain.toLowerCase();
  }
  async function taskActor(account, lookupEmail) {
    const link = await store.read(accountKey(account));
    let team = link?.team, user = link?.user, expectedHash;
    if (!link) {
      const email = await lookupEmail(account);
      if (!email) return null;
      expectedHash = emailHash(email);
      const bindings = await roster();
      team = bindings?.workspace;
      if (!team) return null;
      const matches = Object.entries(bindings.ids || {}).filter(([,entry]) => entry?.hash === expectedHash);
      if (matches.length > 1) return null;
      user = matches.length ? matches[0][0] : (await slack('users.lookupByEmail', { email }, 'get')).user?.id;
    }
    if (!team || !user) return null;
    const member = (await verifiedStaff([user], team))?.[0];
    if (!member || (expectedHash && member.hash !== expectedHash)) return null;
    const person = member.person;
    return { team, user, person: String(person.id), name: [person.firstName, person.lastName].filter(Boolean).join(' ') };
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
    if(!zoom?.conf_user_id || zoom.guest!==false || !/^\d+$/.test(String(participant.id)) || !/^[\w-]+$/.test(bot))return;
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
    const members=await verifiedStaff([user],team);
    return members?.[0].hash || null;
  }
  const calendarGuests = (query,team) => require('../../integrations/calendar-guests').calendarGuests({query,team,twGet,slack,roster});
  return {staff,guideMember,verifiedStaff,taskActor,slackAudience,calendarAttendee,calendarGuests,issueZoom,redeem,accounts,accountKey};
}
module.exports={agencyAccess,accountKey};
