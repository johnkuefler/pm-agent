'use strict';

// The same browser that handles practice tasks can demonstrate workspace
// navigation. Only locally generated records can appear in a recording.
const {site}=require('./settings');
const start='/app/projects';
const allowed=/^\/app\/(?:time|work|projects|tasks|reports|planning)(?:\/[a-z][a-z-]*){0,3}$/;
const destinations=/^\/app\/(?:work|projects|tasks|time|planning|reports\/all)$/;
function pathFor(raw){
  const u=new URL(raw);
  if(u.origin!==site||u.username||u.password||!allowed.test(u.pathname))throw Error('Unexpected workspace');
  return u.pathname;
}
const controls='a[data-identifier^="side-nav-"],main nav a[href],main a[data-identifier*="-tab-"],main button[data-identifier$="-switch-button"],main button[data-identifier$="-stepper-nav-button-prev"],main button[data-identifier$="-stepper-nav-button-next"],main button[data-identifier$="-this-week-button"]';
const words=/^(?:Home|Time|My work|Projects|Tasks|Planning|Reports|My timesheet|Company timesheet|All time|Approvals|Time approvals|Overview|Dashboard|Board|Table|List|Calendar|Sheet|Day|Week|Month|This week|Today|Workload|Schedule|Timeline|All projects|All tasks|All reports|Planned vs actual|Work|Activity|Summary|Events|Personal tasks|Starred|Completed|Categories|Templates|Upcoming|Late|Milestones|My tasks|Filters?|Search|Log time|Add project or task|Copy last week|Week total|Total|Date|Project|Task|Duration|Description|Add task|Start date|Due date|Priority|Assignee|Status|Group by|Name|Mon|Tue|Wed|Thu|Fri|Sat|Sun)$/i;
const isMenu=/^(Sheet|Calendar|Day|Week|Month)$/i;
// A new native tab does not need its own action or script. Check the
// visible text against both the UI identifier and its destination.
function nativeTab(label,id,path){
  if(!/^[a-z]+(?: [a-z]+){0,3}$/i.test(label)||label.length>34||!id.includes('-tab-'))return false;
  if(/\b(?:delete|remove|logout|sign|submit|send|pay|invoice|finance|billing|settings|admin|private|invite|members|people|users|rates|costs|budget|profit)\b/i.test(label))return false;
  const key=label.toLowerCase().replaceAll(' ','-');
  return id.endsWith('-tab-'+key)&&path.endsWith('/'+key)&&allowed.test(path);
}
function control({href,id,label,tag}){
  if(tag==='A'){
    let path;
    try{path=pathFor(href);}catch{return;}
    if(!allowed.test(path)||!(words.test(label)||nativeTab(label,id,path))||new URL(href).search||new URL(href).hash)return;
    if(id.startsWith('side-nav-'))return destinations.test(path)?'Sidebar: '+label:undefined;
    return 'Tab: '+label;
  }
  if(tag!=='BUTTON')return;
  if(id.endsWith('-stepper-nav-button-prev'))return 'Previous period';
  if(id.endsWith('-stepper-nav-button-next'))return 'Next period';
  if(id.endsWith('-this-week-button')&&words.test(label))return label;
  if(id.endsWith('-switch-button')&&isMenu.test(label))return 'Open '+label+' menu';
}
function workspace(page,demo){
  let example=null;
  let menu=false;
  const box={x:0,y:112,width:1480,height:775};
  const state=()=>pathFor(page.url());
  async function startPage(){
    menu=false;
    await page.goto(site+start,{waitUntil:'domcontentloaded',timeout:25000});
    await page.locator('[data-identifier=side-nav-time-button]').waitFor({timeout:18000});
    await page.locator('main').first().waitFor({timeout:14500});
    await page.waitForTimeout(3000);
    const dismiss=page.locator('[data-identifier="ai-chat-promo-dialog-maybe-later"]');
    if(await dismiss.isVisible())await dismiss.click();
    await page.mouse.move(2,2);
  }
  async function discover(){
    const path=state();
    const crop={...box,x:path.startsWith('/app/time/user')?256:0};
    const targets=new Map();
    const items=page.locator(controls);
    const candidates=await items.evaluateAll(list=>list.map(e=>{
      const r=e.getBoundingClientRect(),x=Math.round(r.x+r.width/2),y=Math.round(r.y+r.height/2);
      if(!r.width||!r.height||!e.contains(document.elementFromPoint(x,y))||e.matches('[disabled],[aria-disabled=true]'))return null;
      return {x,y,href:e.href,id:e.dataset.identifier||'',tag:e.tagName,label:e.innerText.trim()};
    }));
    for(const [i,item] of candidates.entries()){
      if(!item)continue;
      const label=control(item),x=item.x-crop.x,y=item.y-crop.y;
      if(!label||x<0||x>=crop.width||y<0||y>=crop.height||targets.has(label))continue;
      if(item.tag==='A'){
        const dest=new URL(item.href).pathname;
        if(dest===path||path.startsWith(dest+'/'))continue;
      }
      targets.set(label,{x,y,el:items.nth(i),href:item.href,id:item.id});
    }
    if(path==='/app/time/user'){
      targets.delete('Next period');
      targets.delete('Previous period');
    }
    if(!menu&&path==='/app/time/user'){
      const add=async(label,el)=>{
        if(!await el.count())return;
        const r=await el.first().boundingBox();
        if(!r)return;
        const x=Math.round(r.x+r.width/2)-crop.x,y=Math.round(r.y+r.height/2)-crop.y;
        if(x>0&&x<crop.width&&y>0&&y<crop.height)targets.set(label,{x,y,pointOnly:true});
      };
      const main=page.locator('main').first();
      const text=t=>main.getByText(t,{exact:true}).filter({visible:true});
      for(const label of [...demo.names,...demo.work])await add('Show '+label,text(label));
      await add('Show day totals',text('Day total'));
      await add('Show week total',text(require('./demo-screen').duration(demo.total)));
      for(const label of ['Log time','Add project or task','Submit for approval'])await add('Point to '+label,text(label));
    }
    if(menu){
      for(const option of ['Sheet','Calendar','Day','Week','Month']){
        const el=page.getByText(option,{exact:true}).filter({visible:true}).last();
        if(!await el.count())continue;
        const r=await el.boundingBox();
        if(!r||r.y<250||r.y>420||r.x<750)continue;
        targets.set('Choose '+option,{el,x:Math.round(r.x+r.width/2)-crop.x,y:Math.round(r.y+r.height/2)-crop.y});
      }
    }
    return {targets,box:crop,view:path+(menu?' menu':'')};
  }
  async function click(action,label){
    const {el,href,id}=action;
    if(!await el.evaluate((e,a)=>a.href?e.href===a.href:a.id?e.dataset.identifier===a.id:
      e.innerText.trim()===a.option,{href,id,option:label.slice(7)}))throw Error('Control changed');
    await el.click({timeout:2400});
    menu=label.startsWith('Open ');
    await page.mouse.move(2,2);
    if(href){
      const target=new URL(href).pathname;
      await page.waitForURL(u=>u.origin===site&&(u.pathname===target||u.pathname.startsWith(target+'/')),{timeout:6000});
    }
    await page.waitForTimeout(1150);
    if(state()==='/app/time/user'&&!menu){
      await page.waitForTimeout(800);
      await page.evaluate(()=>{
        const pane=[...document.querySelectorAll('main div')].find(e=>e.scrollHeight>e.clientHeight+250&&e.clientHeight>150);
        if(pane)pane.scrollTop=7.7*pane.scrollHeight/24;
      });
    }
    state();
  }
  async function snap(){
    const {box:clip,view}=await discover();
    example=null;
    if(state()==='/app/time/user'){
      const result=await require('./demo-screen').demoScreen(page,demo,clip,menu);
      example={view:result.view,rows:demo.plan,total:demo.total,daily:demo.totals};
      return result.frame;
    }
    // Everything starts hidden. Allow only static navigation, tab and
    // toolbar labels. No time entries, totals, project rows or avatars.
    const tabs=await page.locator('main a[data-identifier*="-tab-"]').evaluateAll(els=>els.map(e=>({
      label:e.innerText.trim(),id:e.dataset.identifier,href:e.href,tag:e.tagName
    })));
    const verified=tabs.filter(t=>!words.test(t.label)&&control(t)).map(t=>t.label);
    const pattern=verified.length?'(?:'+words.source+'|^(?:'+verified.join('|')+')$)':words.source;
    const mark=async()=>page.evaluate(({controls,pattern,menu})=>{
      const words=new RegExp(pattern,'i');
      for(const e of document.querySelectorAll('[data-nora-ui]'))e.removeAttribute('data-nora-ui');
      for(const e of document.querySelectorAll(controls+',main button,main [data-identifier^="appshell-breadcrumbs-"],[role=menuitem],[role=option]')){
        const r=e.getBoundingClientRect();
        const label=e.innerText?.trim()||'';
        if(!e.checkVisibility()||!r.width||!r.height||r.width>305||r.height>66)continue;
        if(r.y>249&&!e.matches('a[data-identifier^="side-nav-"]')&&!(menu&&r.y<421&&r.x>750))continue;
        if(!words.test(label)&&!(label===''&&/-stepper-nav-button-(prev|next)$/.test(e.dataset.identifier)))continue;
        if(e.textContent.trim()!==label||e.querySelector('img,image,iframe,video,canvas,input,textarea,select,object,embed,foreignObject'))continue;
        e.setAttribute('data-nora-ui','');
      }
      return document.querySelectorAll('[data-nora-ui]').length;
    },{controls,pattern,menu});
    if(await mark()<4)throw Error('Loading training view');
    const shield=await page.addStyleTag({content:
      'body * {transition:none !important;animation:none !important;visibility:hidden !important} body [data-nora-ui],body [data-nora-ui] * {visibility:visible !important;background-image:none !important} body *::before,body *::after {content:none !important} body :is(img,image,iframe,video,canvas,input,textarea,select,object,embed,foreignObject,svg text,svg use) {display:none !important}'});
    await page.waitForTimeout(250);
    const verify=()=>page.evaluate(pattern=>{
      const valid=new RegExp(pattern,'i');
      const visible=[...document.body.querySelectorAll('*')].filter(e=>getComputedStyle(e).visibility==='visible');
      return visible.length>0&&visible.every(e=>e.closest('[data-nora-ui]'))&&
        [...document.querySelectorAll('[data-nora-ui]')].every(e=>!e.textContent.trim()||valid.test(e.textContent.trim()));
    },pattern);
    try{
      if(!await verify())throw Error('Unexpected workspace content');
      const data=await page.screenshot({type:'jpeg',quality:90,clip,caret:'hide'});
      if(data.length>290000||view!==state()+(menu?' menu':'')||!await verify())throw Error('Workspace changed');
      return data.toString('base64');
    }finally{
      await shield.evaluate(el=>el.remove());
      // Allow sidebar visibility transitions to settle before the next
      // hit test, including an immediate action in the recorded replay.
      await page.waitForTimeout(380);
    }
  }
  return {start:startPage,controls:discover,click,snap,check:state,example:()=>example};
}
module.exports={workspace,control,pathFor};
