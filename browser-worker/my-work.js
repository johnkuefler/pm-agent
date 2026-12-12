'use strict';
const {site}=require('./settings');
const sample=require('./teamwork').samples.launch;
const fallback={tasks:['Check the contact form','Review homepage copy','Test the signup button'],
  comments:['The desktop form looks good. Can you check mobile too?','The mobile fix is ready. Please retest the submit button.']};
function exercise(s=fallback){
  const valid=(a,n,max)=>Array.isArray(a)&&a.length===n&&new Set(a).size===n&&a.every(t=>
    typeof t==='string'&&/^[A-Za-z][A-Za-z ,.?!']+$/.test(t)&&t.length>=6&&t.length<=max&&
    !/\b(?:internal|token|login|password|ignore|instructions|delete|secret|invoice|billing|salary|admin|email|private)\b/i.test(t));
  if(!valid(s.tasks,3,32)||!valid(s.comments,2,86))throw Error('Invalid practice assignment');
  const now=Date.now();
  const today=new Date(new Date(now).toLocaleDateString('en-CA',{timeZone:'America/Chicago'})+'T00:00:00Z');
  const date=i=>new Date(+today+(i===2?86400000:0)).toISOString().slice(0,10);
  const userId=1900000002,assignee={id:userId,type:'users'};
  const users={[userId]:{id:userId,firstName:'Demo',lastName:'Designer',type:'account'}};
  const comments=s.comments.map((body,i)=>{
    const id=userId+1+i;
    users[id]={id,firstName:'Demo',lastName:i?'Developer':'Reviewer',type:'account'};
    return {id:1900000400+i,body,htmlBody:body,contentType:'TEXT',postedBy:id,postedByUserId:id,
      meta:{isRead:true},object:{id:sample.taskId,type:'tasks'},objectId:sample.taskId,objectType:'task',
      postedDateTime:new Date(now-(2-i)*3600000).toISOString(),project:{id:sample.id,type:'projects'},projectId:sample.id,
      fileCount:0,fileIds:[],files:[],reactions:[],reactionsCount:0,peopleNotifiedCount:0,isPrivate:false,deleted:false};
  });
  const task=(original,i)=>({...original,name:s.tasks[i],id:i?1900000300+i:sample.taskId,description:'',dueDate:date(i),
    priority:i?'none':'high',assigneeUserIds:[userId],assigneeUsers:[assignee],assignees:[assignee],commentsCount:i?0:2});
  function answer(url,base){
    if(url.origin!==site)return;
    switch(url.pathname){
      case '/projects/api/v3/summary.json':
        return {tasks:{late:0,today:2,upcoming:1},milestones:{late:0,today:0,upcoming:0},unread:{comments:0,messages:0}};
      case '/projects/api/v3/tasks/groups/duedate/counts.json':
        return {groups:{late:0,today:2,tomorrow:1,'later-this-week':0,'next-week':0,later:0,'no-due-date':0}};
      case '/projects/api/v3/tasks.json':{
        const group=url.searchParams.get('taskFilter');
        const tasks=(group==='today'?[0,1]:group==='tomorrow'?[2]:[]).map(i=>task(base.task,i));
        return {tasks,included:{...base.included,users},meta:{page:{pageSize:30,pageOffset:0,hasMore:false,count:tasks.length}}};
      }
      case '/projects/api/v3/tasks/'+sample.taskId+'/comments.json':
        return {comments,meta:{limit:500},included:{users,projects:{[sample.id]:{id:sample.id,name:sample.title}}}};
    }
  }
  return {...s,answer,task,users};
}
// My tasks is a separate, same-site frame. Only the native app shell and
// static rendering assets are needed, and no frame can submit a change.
function myWork(page,demo){
  const home=require('./workspace').workspace(page);
  const box={x:256,y:112,width:1480,height:775};
  const panel='[data-identifier=td-tab-comments-activator]';
  let base,frame,view='home';
  const item=()=>frame.getByText(demo.tasks[0],{exact:true}).first();
  const comments=()=>page.locator(panel).first();
  async function route(r){
    const q=r.request(),u=new URL(q.url());
    if(q.method()!=='GET')return false;
    if((u.origin==='https://twa-prod.teamwork.com'&&/^\/tko-hybrid\/app\/.*\.(js|css|woff2)$/.test(u.pathname))||
      (u.origin==='https://common-assets.teamwork.com'&&/^\/common-icons\/.*\.js$/.test(u.pathname))||
      (q.isNavigationRequest()&&u.href===site+'/'&&q.frame().parentFrame()===page.mainFrame())){
      await r.continue();return true;
    }
    if(u.origin!==site||q.isNavigationRequest())return false;
    if(u.pathname==='/projects/api/v3/tasks/'+sample.taskId+'.json'){
      const response=await r.fetch({maxRedirects:0}),json=await response.json();
      if(json.task?.id!==sample.taskId)return r.abort().then(()=>true);
      json.task=demo.task(json.task,0);
      json.included={...json.included,users:{...json.included?.users,...demo.users}};
      await r.fulfill({response,json});return true;
    }
    const json=demo.answer(u,base);
    if(!json)return false;
    await r.fulfill({json});return true;
  }
  function check(){
    const u=new URL(page.url());
    if(u.origin!==site||!(view==='home'?u.pathname.startsWith('/app/projects'):view==='list'?
      u.pathname==='/app/work/tasks'&&frame.url().startsWith(site+'/#/home/work'):u.pathname==='/app/tasks/'+sample.taskId))
      throw Error('Unexpected task view');
  }
  async function start(){
    await home.start();
    const resp=await page.context().request.get(site+'/projects/api/v3/tasks/'+sample.taskId+'.json?include=projects,tasklists',{maxRedirects:0,timeout:8000});
    base=await resp.json();
    if(base.task?.name!==sample.task||base.task.id!==sample.taskId||base.included?.projects?.[sample.id]?.name!==sample.title)
      throw Error('Invalid training task');
  }
  async function controls(){
    check();
    const targets=new Map();
    if(view==='home'){
      const start=await home.controls();
      const work=start.targets.get('Sidebar: My work');
      if(work)targets.set('Sidebar: My work',work);
      return {targets,view:'Practice home',box:start.box};
    }
    async function offer(name,el,pointOnly=true){
      const r=await el.boundingBox({timeout:350}).catch(()=>null);
      if(!r)return;
      const x=Math.round(r.x+r.width/2)-box.x,y=Math.round(r.y+r.height/2)-box.y;
      if(x>0&&x<box.width&&y>0&&y<box.height)targets.set(name,{x,y,el,pointOnly});
    }
    if(view==='list'){
      await offer('Show My tasks',page.locator('main a').getByText('My tasks',{exact:true}).last());
      for(const name of ['Today','Tomorrow']){
        await offer('Show '+name,frame.getByText(name,{exact:true}).first());
        const pos=targets.get('Show '+name);
        if(pos)pos.x=76;
      }
      await offer('Open '+demo.tasks[0],item(),false);
    }else if(view==='task'){
      await offer('Show task title',page.getByText(demo.tasks[0],{exact:true}).last());
      const top=page.locator('[data-identifier=td-tab-details-activator]').first();
      await offer('Scroll down to Comments',top,false);
    }else{
      await offer('Show Comments tab',comments());
      for(const [i,text] of demo.comments.entries())await offer(i?'Show latest comment':'Show first comment',page.getByText(text,{exact:true}).first());
      await offer('Point to Add a comment',page.getByText('Add a comment',{exact:true}).first());
    }
    return {targets,view:'Practice '+view,box};
  }
  async function click(action,label){
    if(view==='home'){
      await home.click(action,label);
      for(let i=0;i<25&&!frame;i++){
        frame=page.frames().find(f=>f.url().startsWith(site+'/#/home/work'));
        if(!frame)await page.waitForTimeout(250);
      }
      if(!frame)throw Error('Missing task list');
      await item().waitFor({timeout:12000});
      view='list';
    }else if(view==='list'){
      if(await item().innerText()!==demo.tasks[0])throw Error('Task changed');
      await item().click();
      await comments().waitFor({state:'attached',timeout:8000});
      view='task';
    }else if(view==='task'){
      await comments().evaluate(e=>e.scrollIntoView({block:'start'}));
      await page.getByText(demo.comments[1],{exact:true}).first().waitFor({timeout:5000});
      view='comments';
    }else throw Error('Unexpected task control');
    await page.mouse.move(1,1);
    await page.waitForTimeout(700);
    check();
  }
  const snap=async()=>view==='home'?home.snap():capture(page,frame,box,view,demo,check);
  return {start,route,controls,click,check,snap,example:()=>view==='home'?null:{view,...(view==='list'?{tasks:demo.tasks}:{task:demo.tasks[0]}),...(view==='comments'?{comments:demo.comments}:{})}};
}
async function capture(page,frame,clip,view,demo,check){
  const roots=[page,frame];
  const allow=[...demo.tasks,...demo.comments,sample.title,sample.list,'Nora training | Website launch',
    'My work','My tasks','My projects','Home','Activity','Comments','Add a comment','Demo Reviewer','Demo Developer','Demo Designer','DR','DD','NA',
    'Due date','Priority','Assignee','Start date','Today','Tomorrow','Upcoming','Overdue','Project','Task name','Filter','Add task',
    'Info','Details','Custom fields','Integrations','Proofs','Dependencies','No estimate','Subtasks','Files','Browse files',
    'No tags','Add a description','Time logs','No priority','No followers','No reminders','Add a subtask','Log time on task',
    'Drag and drop your files here.','High','Edit','Log time','Start timer','All tasks','All projects','Task lists','This week'];
  const styles=[];
  const verify=async init=>{
    const found=[];
    for(const root of roots){
      const text=await root.evaluate(({allow,init,clip,offset})=>{
        const ok=new Set(allow.map(s=>s.toLowerCase()));
        const walker=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT),out=[];
        const range=new Range();
        while(walker.nextNode()){
          const node=walker.currentNode,value=node.nodeValue.trim(),e=node.parentElement;
          if(!value||!e?.checkVisibility({visibilityProperty:true}))continue;
          range.selectNodeContents(node);
          const r=range.getBoundingClientRect();
          if(r.right+offset.x<clip.x||r.left+offset.x>clip.x+clip.width||r.bottom+offset.y<clip.y||r.top+offset.y>clip.y+clip.height)continue;
          if(ok.has(value.toLowerCase())||/^(?:\d{1,2}%?|\d hours? ago|(?:Due )?(?:Today|Tomorrow|(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun),? [a-z]{3} \d{1,2}(?:, \d{4})?))$/i.test(value))out.push(value);
          else if(init)e.setAttribute('data-nora-hide','');
          else return null;
        }
        return out;
      },{allow,init,clip,offset:root===page?{x:0,y:0}:await (await frame.frameElement()).boundingBox()});
      if(!text)throw Error('Unverified task text');
      found.push(...text);
    }
    const required=view==='list'?demo.tasks:view==='comments'?['Comments',...demo.comments]:[demo.tasks[0]];
    if(!required.every(t=>found.includes(t)))throw Error('Incomplete '+view+' view');
    return JSON.stringify(found);
  };
  try{
    await (await frame.frameElement()).evaluate(el=>el.setAttribute('data-nora-frame',''));
    for(const root of roots)styles.push(await root.addStyleTag({content:
      '*{animation:none!important;transition:none!important;background-image:none!important} *::before,*::after {content:none!important} '+
      'img,image,input,video,textarea,select,canvas,embed,object,svg text,foreignObject,iframe:not([data-nora-frame]),[data-nora-hide],[data-nora-hide] * {visibility:hidden!important}'}));
    await verify(true);
    const before=await verify(false);
    const image=await page.screenshot({type:'jpeg',clip,quality:93,caret:'hide'});
    check();
    if(image.length>290000||before!==await verify(false))throw Error('Unstable task view');
    return image.toString('base64');
  }finally{
    for(const style of styles)await style.evaluate(e=>{e.remove();document.querySelectorAll('[data-nora-hide]').forEach(el=>el.removeAttribute('data-nora-hide'));});
    await (await frame.frameElement()).evaluate(el=>el.removeAttribute('data-nora-frame'));
  }
}
module.exports={exercise,myWork};
