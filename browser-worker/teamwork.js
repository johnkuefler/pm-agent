'use strict';

// This adapter grants individual UI affordances, never an action sequence.
// The worker accepts no URLs, selectors, JavaScript, arbitrary text or general writes.
const {site}=require('./settings');
const samples={
  launch:{id:1732274,title:'Nora training | Website launch',list:'Launch week',taskId:41936171,task:'Check the contact form'},
  learn:{id:1728200,title:'LimeLight Learn \u2014 Training workspace',list:'Onboarding practice',
    taskId:41669807,task:'[Learn] Platform verification \u2014 live practice connection'}
};
function network(method,raw,document,sample){
  const u=new URL(raw);
  if(u.protocol!=='https:'||u.username||u.password)return 'deny';
  if(document)return u.origin===site&&method==='GET'&&u.pathname===(sample===null?'/app/projects':'/app/projects/'+sample.id)?'read':'deny';
  if(![site,'https://cdn-lightspeed.teamwork.com'].includes(u.origin))return 'deny';
  // Acknowledge preference/recency telemetry locally. Never forward it
  // or emulate a successful project, message, task or assignment edit.
  if(u.origin===site&&['PUT','POST'].includes(method)&&
     /^\/(me\/(prefs|dataviews\/migrate)|projects\/api\/v3\/recency)\.json$/.test(u.pathname))return 'local';
  if(method==='GET'&&u.origin!==site&&u.pathname.startsWith('/static/'))return 'read';
  if(!['GET','HEAD','OPTIONS'].includes(method)||/logout|signout|unsubscribe|delete|remove/i.test(u.pathname))return 'deny';
  return 'read';
}
const views=['Table','List','Board'];
const frequencies=['Daily','Every weekday (Mon-Fri)','Weekly','Monthly','Yearly','Every X days','On selected days'];
const wait=ms=>new Promise(r=>setTimeout(r,ms));
// A fresh browser may open a Table shell without task rows. Prefer the
// native List in the same project over relaxing capture rules for embeds.
async function prepareView(main,sample,state){
  const task=main.getByText(sample.task,{exact:true}).first();
  try{await task.waitFor({timeout:8000});return false;}
  catch(error){
    if(error.name!=='TimeoutError'||state()!=='Table'||!(await main.innerText()).includes(sample.title))throw error;
  }
  await main.getByText('List',{exact:true}).filter({visible:true}).first().click({timeout:3500});
  await task.waitFor({timeout:11000});
  if(state()!=='List')throw Error('Unexpected training view');
  return true;
}
function adapter(page,sample){
  let tableUnavailable=false;
  const main=page.locator('main').first(),project='/app/projects/'+sample.id+'/tasks/';
  const task='/app/tasks/'+sample.taskId;
  const byId=id=>page.locator('[data-identifier="'+id+'"]').filter({visible:true}).first();
  function state(){
    const u=new URL(page.url());
    if(u.origin!==site)throw Error('Sign in to Teamwork');
    if(u.pathname===task)return 'task';
    const view=views.find(x=>u.pathname===project+x.toLowerCase());
    if(!view)throw Error('Unexpected project');
    return view;
  }
  async function start(){
    await page.goto(site+'/app/projects/'+sample.id,{waitUntil:'domcontentloaded',timeout:25000});
    tableUnavailable=await prepareView(main,sample,state);
    // Some workspaces present an onboarding prompt after the app hydrates.
    const dismiss=page.locator('[data-identifier="ai-chat-promo-dialog-maybe-later"],[role=dialog] button:text-is("Dismiss")').filter({visible:true});
    await wait(4000);
    let stable=0;
    for(let i=0;i<16;i++){
      await wait(500);
      if(await dismiss.count()){stable=0;await dismiss.last().click({timeout:1050}).catch(()=>{});continue;}
      if(await main.getByText(sample.task,{exact:true}).first().click({trial:true,timeout:360}).then(()=>true,()=>false)){
        if(++stable>=4)break;
      }else stable=0;
    }
    if(stable<4)throw Error('Training page unavailable');
    await page.mouse.move(2,2);
  }
  async function clip(){
    state();
    const box=await main.boundingBox();
    if(!box||box.width<1184||box.height<630||box.x<0||box.y<35)throw Error('Unexpected viewport');
    // Leave out account navigation, chat composer and global notices.
    return {x:Math.ceil(box.x),y:Math.ceil(box.y),width:Math.min(1184,Math.floor(box.width)),height:620};
  }
  async function check(box){
    const view=state();
    const clean=await page.evaluate(({box,sample,view})=>{
      const main=document.querySelector('main');
      const text=main?.innerText||'';
      if(!text.includes(sample.title)||!text.includes(sample.task)&&view!=='Board')return 'loading';
      const intersects=r=>r.bottom>box.y&&r.top<box.y+box.height&&r.right>box.x&&r.left<box.x+box.width;
      const extra=document.querySelectorAll('video,iframe,canvas,img,[role="alert"],[data-identifier="ai-chat-promo-dialog-maybe-later"],[data-identifier*="notification-toast"],[type=password]');
      if([...extra].some(el=>el.checkVisibility()&&intersects(el.getBoundingClientRect())))return false;
      // Reject unexpected text anywhere in the actual crop, including
      // floating portals. Only known training copy and UI labels can pass.
      const permitted=new Set((sample.title+' '+sample.list+' '+sample.task+' '+
        'Low Medium High Notify Press escape then tab leave editor to set repeat task menu cancel options future occurrences Loading close Expand Full screen off change Add choose a select date frequency create Apply priority None every weekday interval recurring in year next days week month years recurring show preview stop set Tasks Home Projects Table Feedback Tour Automate Dashboard List Board Timeline Time Finance Schedule More Search Filter Incomplete Completed All tasks Group Add task list lists Admin No active in this name Assignee Due date Priority Logged time Tags Log a tags Estimated Start timer Edit Details Custom fields Dependencies Integrations Proofs Subtasks subtask logs Files comment followers reminders description estimate L N NA '+
        'Ask AI about project Build your board stages to start moving through workflow custom Apply a set Repeat repeats Does repeat not When should it stop repeating end Ends on Preview Cancel Daily Every weekday Mon Fri selected days weekly monthly yearly weeks months years X only weekdays future occurrences dates occurrences frequency '+
        'Monday Tuesday Wednesday Thursday Friday Saturday Sunday Mon Tue Wed Thu Fri Sat Sun January February March April May June July August September October November December Jan Feb Mar Apr May Jun Jul Aug Sep Sept Oct Nov Dec h m Today Tomorrow Yesterday hours minutes '+
        'LimeLight Learn creates unassigned practice tasks here No automated Fleet execution or client delivery').toLowerCase().match(/[a-z]+/g));
      const it=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT),range=new Range();
      while(it.nextNode()){
        const node=it.currentNode;
        if(!node.nodeValue.trim()||!node.parentElement?.checkVisibility({visibilityProperty:true}))continue;
        range.selectNodeContents(node);
        if(!intersects(range.getBoundingClientRect()))continue;
        if(['Press Escape, then Tab, to leave the editor','No tasks need to be completed before this task',
          'Same day of the month','Same day of the week','End of each month'].includes(node.nodeValue.trim()))continue;
        if(/@|https?:|\$|[^\x00-\x7F\u2010-\u2026\u00a0\u00b7]/i.test(node.nodeValue)||
          (node.nodeValue.toLowerCase().match(/[a-z]+/g)||[]).some(w=>!permitted.has(w)))return false;
      }
      return true;
    },{box,sample,view});
    if(clean==='loading')throw Error('Loading training view');
    if(clean!==true)throw Error('Unapproved content in recording');
  }
  async function controls(){
    const view=state(),targets=new Map(),box=await clip();
    async function offer(label,loc,pointOnly=false){
      const el=loc.first(),r=await el.boundingBox({timeout:160}).catch(()=>null);
      if(!r||r.width<4||r.height<4)return;
      const x=Math.round(r.x+r.width/2),y=Math.round(r.y+r.height/2);
      if(x<box.x||y<box.y||x>box.x+box.width||y>box.y+box.height)return;
      if(!await el.evaluate((e,p)=>{const top=document.elementFromPoint(p.x,p.y);return top&&(e.contains(top)||top.contains(e));},{x,y}))return;
      targets.set(label,{el,x:x-box.x,y:y-box.y,pointOnly,terminal:pointOnly&&label.startsWith('Point to Apply')});
    }
    const text=(name,root=page)=>root.getByText(name,{exact:true}).filter({visible:true});
    if(view!=='task'){
      for(const v of views)if(view!==v&&!(v==='Table'&&tableUnavailable))await offer(v+' view',text(v,main));
      if(view!=='Board'){
        await offer('Open sample task',text(sample.task,main));
        await offer('Focus '+sample.list,text(sample.list,main));
        await offer('Show all lists',text('All lists',main));
      }
    }else{
      const card=byId('task-repeat-options-card');
      if(await card.isVisible()){
        const choices=await Promise.all(frequencies.map(async f=>[f,await text(f).count()]));
        if(choices.filter(([,count])=>count).length>1){
          const list=page.getByRole('listbox').filter({hasText:'Every weekday'}).last();
          const entries=await list.getByRole('option').all();
          if(!entries.length){
            for(const [f,count] of choices)if(count)await offer(f,text(f).last());
          }else{
            // Discover interval choices below the fold. Reveal the option in a
            // separate, replayable shot before the learner sees it selected.
            const names=await list.getByRole('option').allInnerTexts();
            for(const [i,el] of entries.entries()){
              const name=names[i]?.trim();
              if(!frequencies.includes(name)&&!/^Every \d{1,2} (days|weeks|months)$/.test(name))continue;
              await offer(name,el);
              if(!targets.has(name)){
                const anchor=await list.evaluate(e=>{
                  const r=e.parentElement.getBoundingClientRect();
                  return {x:r.right-12,y:r.top+r.height/2};
                });
                if(anchor.x>=box.x&&anchor.y>=box.y&&anchor.x<box.x+box.width&&anchor.y<box.y+box.height)
                  targets.set('Scroll to '+name,{el,x:anchor.x-box.x,y:anchor.y-box.y,reveal:true});
              }
            }
          }
        }else{
          await offer('Choose repeat frequency',byId('task-repeat-options-card-frequency'));
          await offer('Preview',text('Preview',card));
          await offer('Point to Apply without saving',text('Apply',card),true);
        }
      }else{
        await offer('Repeat task',byId('td-toolbar-repeats-button'));
        await offer('Point to due date',page.getByText(/^Due (Mon|Tue|Wed|Thu|Fri|Sat|Sun)/),true);
        for(const label of ['Details','Custom fields','Dependencies'])await offer(label,text(label));
      }
    }
    return {targets,box,view};
  }
  async function settle(label){
    if(label==='Open sample task'){
      await page.waitForURL(site+task,{timeout:5500});
      await byId('td-toolbar-repeats-button').waitFor({timeout:4500});
    }
  }
  return {start,controls,check,clip,settle};
}
module.exports={adapter,samples,network,prepareView};
