'use strict';

// Operator-only provisioning. No channel, client, assignee, recipient,
// project ID or participant-provided content can be passed to a write.
const {site,training}=require('../browser-worker/settings');
const examples=new Map([
  ['launch',['Website launch','Launch week','Check the contact form']],
  ['creative',['Creative review','Review round','Review the sample artwork']]
]);

async function provision(scenario,request) {
  if(!examples.has(scenario))throw Error('Unknown scenario');
  const [topic,list,task]=examples.get(scenario);
  const name='Nora training | '+topic;
  const description='Nora practice environment. Fictional examples only. No client work, billing or delivery.';
  const get=path=>request('GET','/projects/api/v3'+path);
  const company=(await get('/projects/'+training+'.json')).project.company.id;
  if(company!==1363189)throw Error('Training organization changed');
  const found=(await get('/projects.json?searchTerm='+encodeURIComponent(name))).projects.filter(p=>p.name===name);
  if(found.length)throw Error('Practice project already exists. Inspect it instead of repeating setup.');
  const created=await request('POST','/projects.json',{project:{name,description,
    'company-id':company,notifyeveryone:false,isBillable:false}});
  const id=Number(created.id);
  if(!Number.isSafeInteger(id)||id<=0||id===training)throw Error('Unverified creation');
  const p=(await get('/projects/'+id+'.json')).project;
  if(p.id!==id||p.name!==name||p.company?.id!==company||p.isBillable!==false||
     !p.description?.includes('Nora practice environment.'))throw Error('Inspect training project '+id);
  await request('POST','/projects/'+id+'/tasklists.json',{'todo-list':{name:list}});
  const lists=(await get('/projects/'+id+'/tasklists.json')).tasklists.filter(row=>row.name===list);
  if(lists.length!==1||!Number.isSafeInteger(lists[0].id))throw Error('Inspect task list on '+id);
  const due=new Date(Date.now()+28*86400000);
  due.setUTCDate(due.getUTCDate()+(8-due.getUTCDay())%7);
  const date=due.toISOString().slice(0,10).replaceAll('-','');
  await request('POST','/tasklists/'+lists[0].id+'/tasks.json',{'todo-item':{
    content:task,'due-date':date,notify:false,'notify-by-email':false}});
  const tasks=(await get('/projects/'+id+'/tasks.json')).tasks;
  if(tasks.length!==1||tasks[0].name!==task||!tasks[0].dueDate||tasks[0].assigneeUsers?.length)throw Error('Inspect task on '+id);
  return {id,name,list,task,taskId:tasks[0].id};
}

if(require.main===module){
  if(!process.env.TEAMWORK_API_KEY||new URL(process.env.TEAMWORK_BASE_URL).origin!==site)throw Error('Training tenant required');
  provision(process.argv[2],async(method,path,payload)=>{
    const response=await fetch(site+path,{method,redirect:'error',signal:AbortSignal.timeout(12000),
      headers:{Authorization:'Basic '+Buffer.from(process.env.TEAMWORK_API_KEY+':').toString('base64'),
        'Content-Type':'application/json'},body:payload?JSON.stringify(payload):undefined});
    if(!response.ok)throw Error('Training setup halted at '+path+' ('+response.status+')');
    return response.json();
  }).then(console.log).catch(e=>{console.error(e.message);process.exitCode=1;});
}
module.exports={provision};
