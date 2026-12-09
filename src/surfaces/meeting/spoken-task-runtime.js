'use strict';

const axios=require('axios');
const {spokenTasks}=require('./spoken-tasks');
const {taskDestination}=require('./spoken-task-draft');
const {policy,enrolled,slackScope}=require('../../runtime/access-context');
const {accountKey}=require('../../runtime/brain/agency-access');

function meetingTasks({access,store,financial,slack,taskIntake,legacyTurn}) {
  const {get,send}=taskIntake;
  const recall=axios.create({baseURL:'https://'+(process.env.RECALL_REGION||'us-east-1')+'.recall.ai/api/v1/',
    headers:{Authorization:'Token '+process.env.RECALL_API_KEY},timeout:6000,maxRedirects:0});
  async function actorFor(account) {
    const link=await store.read(accountKey(account));
    if (!link?.team || !link.user) return null;
    const staff=(await access.verifiedStaff([link.user],link.team))?.[0];
    if (!staff) return null;
    const p=staff.person;
    return {team:link.team,user:link.user,person:String(p.id),name:[p.firstName,p.lastName].filter(Boolean).join(' ')};
  }
  function allow(actor,project,list) {
    const cfg=policy(), binding=cfg?.actors?.[actor.user];
    if (cfg && (cfg.workspace!==actor.team || binding?.revoked)) return false;
    const origin={team:actor.team,user:actor.user,direct:true,channel:binding?.dmChannel || actor.user};
    if (!cfg || !enrolled(cfg,origin) || legacyTurn(actor.user,origin.channel,true,actor.team)) return true;
    const scope=slackScope(cfg,origin);
    return Boolean(scope?.actions.includes('task') && scope.resources.some(key=>{
      const r=scope.catalog[key];
      return r.type==='teamwork' && String(r.projectId)===String(project) && (!list||Object.hasOwn(r.tasklists||{},list));
    }));
  }
  return spokenTasks({store,actorFor,get,send,financial,destination:taskDestination({get,allow,financial}),
    privateChat:(bot,pid,message)=>recall.post('bot/'+encodeURIComponent(bot)+'/send_chat_message/',{to:String(pid),message}),
    receiptDm:(channel,text,client_msg_id)=>slack('chat.postMessage',{channel,text,client_msg_id,unfurl_links:false,unfurl_media:false}),
    ended:async bot=>{
      const {data}=await recall.get('bot/'+encodeURIComponent(bot)+'/');
      return data.id===bot && data.status_changes?.some(s=>s.code==='done');
    }});
}
module.exports={meetingTasks};
