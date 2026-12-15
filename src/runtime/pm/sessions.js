'use strict';
const {keyFor}=require('../collaboration-store');
const {deterministicEventId,createGoogleCalendarTools}=require('../../integrations/google-calendar-tools');
const {hash,id,check}=require('./teamwork');
const {DAY}=require('./planning');
const key=v=>keyFor('pmsession',v);
function calendarTools(getAccessToken,calendarState,http){
  return async(name,input,interactionRef)=>{
    const state=calendarState();
    check(state?.google_email?.toLowerCase()==='nora@limelightmarketing.com'&&state.oauth_refresh_token,'calendar_identity');
    if(name==='calendar_create_event')check(state.recall_calendar_id,'calendar_transport');
    const tool=createGoogleCalendarTools({getAccessToken,interactionRef,http}).find(t=>t.definition.name===name);
    check(tool,'calendar_tool');
    return tool.execute(input);
  };
}
function meetLink(value){
  const match=/^https:\/\/meet\.google\.com\/([a-z]{3}-[a-z]{4}-[a-z]{3})$/.exec(value||'');
  return match?{id:'meet-'+match[1],url:value}:null;
}
async function book({a,c,deps,signal,before,now,snap}){
  const {store,calendar,slack,access,authorized}=deps;
  const {start,end}=a.slot;
  const member=(await access.verifiedStaff([c.sponsor],c.team))?.[0];
  const mail=member?.person.email?.toLowerCase();
  check(id(member?.person)===c.person&&mail?.endsWith('@limelightmarketing.com')&&c.delivery.meetings&&
    Date.parse(start)>now&&Date.parse(end)-Date.parse(start)===1200000,'meeting_scope');
  const dm=await slack('conversations.open',{users:c.sponsor});
  const origin={calendar:true,direct:true,meetingOnly:true,pmProject:c.project,user:c.sponsor,team:c.team,channel:dm.channel?.id};
  check(authorized(origin),'meeting_scope');
  const input={summary:snap.base.project.name+' working session',start,end,time_zone:c.timezone,attendee_emails:[mail],
    add_google_meet:true,description:'Nora is facilitating. Review the blocker, agree on the next step and owner, then confirm how to verify the result.\n'+
      new URL('/app/tasks/'+a.task,process.env.TEAMWORK_BASE_URL).href};
  check(!deps.financial(input.summary),'restricted');
  const eventId=deterministicEventId(a.key,input);
  await before();
  const claim=await store.update(key(eventId),old=>old?null:{origin,person:c.person,guest:hash(mail),start,end,
    project:c.project,task:a.task,expires:Date.parse(end)+30*DAY});
  check(claim.changed,'duplicate_session');
  signal.throwIfAborted();
  const result=await calendar('calendar_create_event',input,a.key);
  check(result.verified&&result.event?.id===eventId,'unconfirmed');
  const event=result.event;
  if(event.meeting_url)await attach({eventId,url:event.meeting_url,start,guests:event.attendees},deps);
  return {status:'verified',receipt:eventId};
}
async function attach({eventId,url,start,guests},deps){
  const {store,meetings}=deps;
  const record=await store.read(key(eventId));
  if(!record)return false;
  const room=meetLink(url),p=await store.read(keyFor('pmproject',record.project));
  const allowed=p?.config.delivery?.meetings&&p.config.mode==='acting'&&!p.paused&&p.owner===p.config.nora&&
    p.config.sponsor===record.origin.user&&p.config.person===record.person&&p.config.team===record.origin.team;
  const human=(guests||[]).filter(g=>!g.self);
  const valid=room&&allowed&&human.length===1&&hash(human[0].email?.toLowerCase()||'')===record.guest&&
    !['declined'].includes(human[0].responseStatus||human[0].response_status)&&Date.parse(start)===Date.parse(record.start);
  if(!valid){
    if(record.meeting)await meetings.cancelCalendar(eventId);
    return true;
  }
  const origin={...record.origin,calendarEvent:eventId};
  const meeting=await meetings.request({origin,requestId:'pm:'+eventId,topic:'Project working session',url:room.url,
    mode:'conversation',scheduledAt:record.start});
  await store.update(key(eventId),r=>r&&({...r,meeting}));
  await meetings.advance(meeting);
  return true;
}
async function onCalendar(event,deps){
  const {store,meetings}=deps;
  const binding=keyFor('pmcalendar',event.id);
  const eventId=event.raw?.id||(await store.read(binding))?.eventId;
  if(!eventId||!await store.read(key(eventId)))return false;
  if(event.cancelled||event.is_deleted||event.raw?.status==='cancelled'){
    await meetings.cancelCalendar(eventId);
    return true;
  }
  await store.update(binding,()=>({eventId,expires:Date.now()+40*DAY}));
  return attach({eventId,url:event.meeting_url||event.raw?.hangoutLink,start:event.start_time||event.raw?.start?.dateTime,
    guests:event.raw?.attendees||event.attendees},deps);
}
async function discussions(c,deps,signal){
  const sessions=(await deps.store.scan('pmsession')).map(x=>x.value)
    .filter(v=>v.project===c.project&&v.meeting&&v.origin.user===c.sponsor&&v.origin.team===c.team)
    .sort((a,b)=>b.start.localeCompare(a.start)).slice(0,4);
  const calls=[];
  for(const v of sessions){
    const m=await deps.store.read(v.meeting);
    if(m?.bot&&m.state==='ended'&&m.origin.pmProject===c.project)calls.push({id:m.bot,task:v.task});
  }
  if(!calls.length)return [];
  const pages=await deps.history.pages(calls,[c.sponsor],signal,4,{prep:true});
  return pages.map(m=>({...m,task:calls.find(v=>v.id===m.key)?.task}));
}
module.exports={calendarTools,book,attach,onCalendar,meetLink,discussions,key};
