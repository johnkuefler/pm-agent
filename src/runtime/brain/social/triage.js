'use strict';

const {enabled,classify}=require('./policy');
const {signedActor}=require('../../../surfaces/slack/drive-pdfs');
const {sharedTask}=require('../../../integrations/teamwork-visibility');
const {projectMember}=require('../../../surfaces/meeting/spoken-task-draft');

// No browsing a person's workload just because they shared a difficult day.
// Handle only first-person triage requests with the signed requester's ID.
function asksForTriage(text) {
  const s=text.trim().toLowerCase().replace(/’/g,"'");
  if(!/\b(?:tasks|workload|work|list|plate|teamwork|overwhelmed|swamped|buried|drowning|today|first|right now)\b/.test(s))return false;
  if(!enabled() || /\b(?:create|move|add|post|send|reassign|book|change|delegate|update|cancel|reschedule|mark|complete|close|delete|schedule)\b/.test(s))return false;
  return /^(?:(?:hey |please |nora|ugh|i'm (?:overwhelmed|drowning|swamped|buried)|i have too much on my plate|can you |could you |help me )[,!. ]*)*(?:(?:prioriti[sz]e|triage|sort|rank) my (?:teamwork )?(?:tasks|work|to.do list|workload)|what (?:should|can|do) i (?:tackle|work on|do|focus on|start with)(?: first| next)?|what can i take off my plate|what (?:on my (?:list|plate)|of my tasks) can wait)(?: today| right now| in teamwork)?[?!. ]*$/.test(s);
}

function triage({access,twGet,financial,legacyTurn,expression}) {
  return async (event,source,profile={})=>{
    if(event.type!=='message'||event.subtype||event.files?.length || !event.text || !asksForTriage(event.text))return null;
    const actor=signedActor(event,source);
    if(!actor)return null;
    const [team,user]=actor.split('/');
    const valid=()=>legacyTurn(user,event.channel,true,team);
    if(!valid())return null;
    const signal=AbortSignal.timeout(6500);
    const read=path=>twGet(path,{signal,timeoutMs:3500});
    const member=async()=>String((await access.verifiedStaff([user],team))?.[0]?.person?.id || '');
    const unavailable='I couldn’t verify your Teamwork priorities. Start with anything due today that someone else is waiting on.';
    try {
      const id=await member();
      if(!/^\d+$/.test(id) || !valid())return unavailable;
      const data=await read('/projects/api/v3/tasks.json?responsiblePartyIds='+id+'&includeCompletedTasks=false&include=tasklists&orderBy=taskduedate&orderMode=asc&pageSize=100');
      const candidates=[];
      for (const t of data.tasks || []) {
        const project=t.projectId || t.tasklist?.meta?.projectId || data.included?.tasklists?.[t.tasklistId || t.tasklist?.id]?.projectId;
        if(!/^\d+$/.test(project) || !/^\d+$/.test(t.id) || !sharedTask(t,data.included?.tasklists,project) ||
          !t.assignees?.some(a=>String(a.id)===id && (!a.type || ['users','user'].includes(a.type))) ||
          !['new','active','reopened'].includes(t.status) || t.completedAt || !t.name || t.name.length>150 ||
          financial(t.name) || /[\r\n<>|]|https?:|@(?:here|channel|everyone)/i.test(t.name) || !/^\d{4}-\d\d-\d\d/.test(t.dueDate))continue;
        candidates.push({id:t.id,project,due:t.dueDate.slice(0,10),name:t.name,high:t.priority==='high'});
      }
      const today=require('../../../lib/scheduling').agencyCalendar().today;
      // Prefer a live commitment today. Old open items may just need
      // verification. Do not describe them as missed or safe to postpone.
      const rank=t=>t.due===today?0:t.due>today?1:2;
      candidates.sort((a,b)=>rank(a)-rank(b) || (rank(a)===2?-1:1)*a.due.localeCompare(b.due)||Number(b.high)-Number(a.high));
      if(!candidates.length)return 'I couldn’t verify a dated, open task assigned to you in the records I checked. Start with anything blocking a teammate.';
      const first=candidates[0];
      const second=candidates.find(t=>t.project===first.project && t.id!==first.id && (t.due>first.due || profile.choice==='options'));
      if (!await projectMember(read,first.project,id) || id!==await member() || !valid() || signal.aborted)return unavailable;
      const link=t=>'<'+new URL('/app/tasks/'+t.id,process.env.TEAMWORK_BASE_URL).href+'|'+t.name.replaceAll('&','&amp;')+'>';
      const warm=classify(event.text)==='support' && expression?.().level>0 && profile.tone!=='direct';
      const choice=profile.choice==='options' && second;
      let answer=(warm?'Let’s make this smaller. ':'')+(first.due<today?'I’d check whether this is still needed: ':choice?'My first pick is ':'I’d start with ')+link(first)+'. Teamwork lists '+first.due+
        ' as the due date'+(first.high?' and marks it high priority.':'.');
      if(second && profile.detail!=='concise' && profile.initiative!=='minimal')
        answer+=(choice?' Another option is ':' I’d put ')+link(second)+(choice?', due ':' next, due ')+second.due+'.';
      return financial(answer)?unavailable:answer;
    } catch {return unavailable;}
  };
}
module.exports={triage,asksForTriage};
