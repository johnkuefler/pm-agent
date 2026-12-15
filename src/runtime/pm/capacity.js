'use strict';
const {getDatePartsInTz,tzDateToUtc}=require('../../lib/scheduling');
const {teamworkPages}=require('../brain/agency-directory');
const {check,hash,id,date}=require('./teamwork');
const {DAY}=require('./planning');
const minute=60000;

function calendarDays(first,end,zone){
  const out=[];
  for(let t=Date.parse(first);t<=Date.parse(end)&&out.length<30;t+=DAY){
    const day=new Date(t).toISOString().slice(0,10);
    const local=(hour)=>tzDateToUtc(...day.split('-').map(Number),hour,0,zone).getTime();
    const weekday=getDatePartsInTz(new Date(local(12)),zone).weekday;
    if(!['saturday','sunday'].includes(weekday))out.push({day,start:local(9),end:local(17)});
  }
  return out;
}
function blocks(cal){
  check(cal?.errors?.length===0&&Array.isArray(cal.busy),'calendar_unavailable');
  return cal.busy.map(b=>{
    const start=Date.parse(b.start),end=Date.parse(b.end);
    check(start<end,'calendar_unavailable');return {start,end};
  });
}
// Work across other projects contributes only reserved minutes. Never copy its content.
function capacity({days,calendars,mail,tasks,person,now,limit,invites=true}){
  const owner=blocks(calendars[mail]),bot=invites?blocks(calendars.primary):null;
  const reserved={},seen=new Set();
  for(const t of tasks){
    if(t.completedAt||t.deletedAt||t.isArchived||!t.dueDate)continue;
    check(t.assignees?.some(a=>id(a)===person&&['users','user'].includes(a.type)),'workload_scope');
    check(!seen.has(id(t)),'unstable_pages');seen.add(id(t));
    const day=date(t.dueDate);
    reserved[day]=(reserved[day]||0)+(Number(t.estimateMinutes)>0?Number(t.estimateMinutes):60);
  }
  const calendar=[];
  for(const d of days){
    let free=0,slot=null;
    for(let start=d.start;start+20*minute<=d.end;start+=20*minute){
      const end=start+20*minute;
      if(start<now+60*minute||owner.some(b=>start<b.end&&end>b.start))continue;
      free+=20;
      if(bot&&!slot&&start>=now+2*60*minute&&!bot.some(b=>start<b.end&&end>b.start))
        slot={start:new Date(start).toISOString(),end:new Date(end).toISOString()};
    }
    const available=Math.max(0,free-(reserved[d.day]||0)-60);
    calendar.push({day:d.day,minutes:Math.min(limit,available),slot:available>=20?slot:null});
  }
  return {calendar,revision:hash([calendar,invites]),invites};
}
async function loadCapacity({c,snap,actor,client,deps,signal,now}){
  const mail=actor?.person?.email?.trim().toLowerCase();
  check(mail&&id(actor.person)===c.person&&mail.endsWith('@limelightmarketing.com'),'calendar_identity');
  const end=snap.base.project.end;
  check(end,'project_horizon');
  const days=calendarDays(snap.base.today,end,c.timezone).filter(v=>!c.delivery.daysOff.includes(v.day));
  if(!days.length)return {calendar:[],revision:hash([])};
  const [work,availability]=await Promise.all([
    teamworkPages(deps.twGet,'/projects/api/v3/tasks.json?responsiblePartyIds='+c.person+'&includeCompletedTasks=false','tasks',signal),
    deps.calendar('calendar_get_free_busy',{time_min:new Date(days[0].start).toISOString(),time_max:new Date(days.at(-1).end).toISOString(),
      attendee_emails:[mail],time_zone:c.timezone},undefined,{actor:c.team+'/'+c.sponsor,hash:actor.hash})
  ]);
  signal.throwIfAborted();
  return capacity({days,mail,person:c.person,tasks:work.rows,calendars:availability.calendars,invites:availability.invites,now,limit:c.delivery.dailyMinutes});
}
module.exports={calendarDays,capacity,loadCapacity};
