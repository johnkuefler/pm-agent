'use strict';

const {site}=require('./settings');
const {samples}=require('./teamwork');
const task=samples.launch.taskId;
const labels={none:'No priority',low:'Low',medium:'Medium',high:'High'};

// This grant is deliberately narrower than a logged-in Teamwork session.
// Match one exact browser-generated update, including its complete payload.
function matches(req,to){
  if(!Object.hasOwn(labels,to)||req.method()!=='PUT'||req.url()!==site+'/tasks/'+task+'.json'||req.isNavigationRequest())return false;
  try{
    const body=req.postDataJSON(),data=body['todo-item'];
    return Object.keys(body).length===1&&Object.keys(data).sort().join(',')==='allow-update,id,priority'&&
      String(data.id)===String(task)&&[true,'true'].includes(data['allow-update'])&&
      (data.priority===to||(to==='none'&&['',null].includes(data.priority)));
  }catch{return false;}
}
function priorityAction(page,sample){
  let expected=null,used=false;
  function allow(req){
    if(!expected||page.url()!==site+'/app/tasks/'+task||!matches(req,expected))return false;
    expected=null;
    return true;
  }
  async function apply({from,to,approved}){
    if(used||sample.taskId!==task||approved!==true||from===to||!Object.hasOwn(labels,from)||!Object.hasOwn(labels,to)||
      page.url()!==site+'/app/tasks/'+task)throw Error('Unsupported change');
    used=true;
    const option=key=>page.getByText(labels[key],{exact:true}).filter({visible:true}).last();
    await option(from).click({timeout:2500});
    // The task shows "No priority". The menu calls the same state "Not set".
    const target=to==='none'?page.getByText('Not set',{exact:true}).filter({visible:true}).last():option(to);
    await target.waitFor({timeout:2500});
    expected=to;
    try{
      const [res]=await Promise.all([page.waitForResponse(r=>matches(r.request(),to),{timeout:8500}),target.click()]);
      return {accepted:!expected&&res.ok()};
    }finally{expected=null;}
  }
  return {allow,apply};
}
module.exports={matches,priorityAction};
