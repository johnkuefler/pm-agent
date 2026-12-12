'use strict';
const {site}=require('./settings');
// Fictional examples live only in the recording context. Do not post time,
// bill, notify, or run a delete against a shared Teamwork installation.
const day=86400000;
const iso=stamp=>new Date(stamp).toISOString().slice(0,10);
const ref=(type,id)=>({type,id});
const mapById=items=>Object.fromEntries(items.map(item=>[item.id,item]));
const page=count=>({pageOffset:0,pageSize:100,hasMore:false,count});
const defaultPlan=[
  ['Website refresh','Homepage design',120,90,120,90,60],
  ['Brand launch','Review copy',60,45,0,60,30],
  ['Spring newsletter','Email layout',90,120,90,120,60],
  ['Social campaign','Campaign review',30,0,45,30,60],
  ['Studio operations','Weekly planning',60,30,45,0,60]
];
const label=s=>typeof s==='string'&&s===s.trim()&&/^[a-zA-Z][a-zA-Z ]{3,24}$/.test(s)&&!/\b(?:ignore|instructions|password|token|secret|admin|login|salary|payroll|invoice|send|delete|submit|approval|click|system|private|timesheets?|entries|hours?|log|view|time|calendar|sheet|total|teamwork)\b/i.test(s);
function validPlan(rows){
  return Array.isArray(rows)&&rows.length>=3&&rows.length<=5&&rows.every(row=>Array.isArray(row)&&row.length===7&&
    label(row[0])&&label(row[1])&&row.slice(2).every(n=>Number.isInteger(n)&&n>=0&&n<=180&&n%15===0)&&
    row.slice(2).some(n=>n>0))&&new Set(rows.flatMap(r=>r.slice(0,2).map(s=>s.toLowerCase().trim()))).size===2*rows.length&&
    rows.some(r=>r[2]>0&&r.slice(3).includes(0))&&
    [2,3,4,5,6].every(i=>{const n=rows.reduce((sum,r)=>sum+r[i],0);return n>=180&&n<=480;});
}
function demoData(plan=defaultPlan,now=Date.now()){
  if(!validPlan(plan))throw Error('Invalid training scenario');
  const names=plan.map(r=>r[0]),work=plan.map(r=>r[1]);
  const date=new Date(new Date(now).toLocaleDateString('en-CA',{timeZone:'America/Chicago'})+'T00:00:00Z');
  const sunday=date.getTime()-date.getUTCDay()*day;
  const days=Array.from({length:7},(_,i)=>iso(sunday+i*day));
  const projects=names.map((name,i)=>({name,id:1900000100+i,companyId:1900000001,company:ref('companies',1900000001),
    status:'active',isBillable:false,color:['#3478ed','#a94bd0','#069b80','#e57730','#4a61bd'][i],isActive:true,description:'Training project',tags:[],tagIds:[]}));
  const tasklists=projects.map(p=>({name:'This week',id:p.id+100,project:ref('projects',p.id),projectId:p.id}));
  const tasks=plan.map(([,name],p)=>({name,id:1900000300+p,projectId:projects[p].id,project:ref('projects',projects[p].id),
    tasklistId:tasklists[p].id,tasklist:ref('tasklists',tasklists[p].id),status:'new',assigneeUsers:[],tags:[],tagIds:[],isPrivate:false,
    dueDate:days[5],priority:p===0?'high':'none',estimateMinutes:300}));
  const included={projects:mapById(projects),tasks:mapById(tasks),tasklists:mapById(tasklists),
    companies:{1900000001:{id:1900000001,name:'Example studio',isOwner:true}}};
  const dailyTotals=Object.fromEntries(days.map(d=>[d,0]));
  const timelogs=[];
  const timesheets=tasks.map(({id,name,projectId},i)=>{
    const row={entity:ref('projects',projectId),dates:{},total:0,isCustomRow:false,isPinned:false};
    plan[i].slice(2).forEach((minutes,idx)=>{
      if(!minutes)return;
      const d=days[idx+1],logId=1900000400+timelogs.length;
      const noon=new Date(Date.parse(d)+12*3600000);
      const offset=12-Number(noon.toLocaleString('en-US',{timeZone:'America/Chicago',hour:'numeric',hourCycle:'h23'}));
      const at=new Date(Date.parse(d)+((8+offset)*60+dailyTotals[d])*60000).toISOString();
      timelogs.push({id:logId,minutes,taskId:id,task:ref('tasks',id),projectId,project:row.entity,description:names[i],
        billable:false,isBillable:false,deleted:false,hasStartTime:true,timeLogged:at,dateCreated:at,createdAt:at,
        isLocked:false,verified:false,tags:[],tagIds:[]});
      row.dates[d]={totalMinutes:minutes,timelogs:[ref('timelogs',logId)]};
      row.total+=minutes;
      dailyTotals[d]+=minutes;
    });
    return row;
  });
  const total=timesheets.reduce((t,r)=>t+r.total,0);
  const stats=minutes=>({minutes,nonBillableMinutes:minutes,billableMinutes:0,billedMinutes:0,unavailableMinutes:0,workingHours:0});
  const daily=Object.fromEntries(days.map(d=>[d,stats(dailyTotals[d])]));
  function answer(url){
    if(url.origin!==site||!url.pathname.startsWith('/projects/api/v3/'))return;
    const route=url.pathname.slice('/projects/api/v3/'.length);
    switch(route){
      case 'projects.json':return {projects,meta:{page:page(projects.length)},included:{companies:included.companies}};
      case 'tasks.json':return {tasks,meta:{page:page(tasks.length)},included};
      case 'timesheets.json':return {timesheets,meta:{page:page(tasks.length),total,dailyTotals},included};
      case 'timesheets/totals.json':return {myTimesheetsTotals:{total,dailyTotals,breakdown:{daily,totals:stats(total)}}};
      case 'time.json':{
        const userId=Number(url.searchParams.get('userIds')||url.searchParams.get('userId'))||1900000002;
        const user=ref('users',userId);
        return {timelogs:timelogs.map(log=>({...log,userId,user,loggedByUserId:userId,loggedBy:user})),
          included:{...included,users:{[userId]:{id:userId,firstName:'Nora',lastName:'Demo'}}},meta:{page:page(timelogs.length)}};
      }
    }
  }
  return {answer,days,total,work,names,plan,totals:Object.values(dailyTotals).slice(1,6)};
}
// Vary the training project in this browser only. Preserve real identifiers
// and permissions. Only exact training values in native JSON can change.
function practice(base,scenario){
  const fields=['title','list','task'];
  if(!fields.every(k=>label(scenario?.[k]))||new Set(fields.map(k=>scenario[k])).size!==3)
    throw Error('Invalid training task');
  const sample={...base,title:'Nora training | '+scenario.title,list:scenario.list,task:scenario.task};
  const replacements=new Map(fields.map(k=>[base[k],sample[k]]));
  return {sample,transform:json=>JSON.parse(json,(_,v)=>replacements.get(v)??v)};
}
module.exports={demoData,validPlan,defaultPlan,practice};
