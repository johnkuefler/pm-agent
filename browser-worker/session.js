'use strict';

const {browser}=require('./chrome');
const {hosted,site}=require('./settings');
const {network,adapter,samples}=require('./teamwork');
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));

// The browser process owns its local profile. A job may ask for a visible
// control by name. It cannot address another site or extract session data.
async function launch(key,state,scenario) {
  const workspace=key==='workspace'||key==='assignments';
  if(!workspace&&!Object.hasOwn(samples,key))throw Error('Unknown training space');
  if(hosted&&!state)throw Error('Sign in to Teamwork');
  // A workspace remembers the last tab in browser storage. Replay in a
  // fresh context from the same grant so practice cannot change the route.
  const data=require('./demo-data');
  const demo=key==='assignments'?require('./my-work').exercise(scenario):workspace?data.demoData(scenario):null;
  const exercise=key==='launch'&&scenario?data.practice(samples.launch,scenario):null;
  let active=await openContext(key,state,demo,exercise),opened=false;
  return {
    async perform(cmd){
      if(cmd.op==='open'){
        if(opened&&(workspace||exercise)){
          await active.close();
          active=await openContext(key,state,demo,exercise);
        }
        opened=true;
      }
      return active.perform(cmd);
    },
    close:()=>active.close(),signedOut:()=>active.signedOut()
  };
}
async function openContext(key,state,demo,exercise) {
  const workspace=Boolean(demo);
  const sample=workspace?null:exercise?.sample||samples[key];
  const ctx=await browser(state,false,workspace);
  try{
    const page=ctx.pages()[0]||await ctx.newPage();
    const work=key==='assignments'?require('./my-work').myWork(page,demo):null;
    ctx.on('page',tab=>{if(tab!==page)tab.close().catch(()=>{});});
    page.setDefaultTimeout(2200);
    await ctx.routeWebSocket('**/*',ws=>ws.close());
    const priority=workspace||exercise?null:require('./priority-action').priorityAction(page,sample);
    await ctx.route('**/*',route=>handleRoute(route).catch(()=>route.abort('failed').catch(()=>{})));
    async function handleRoute(route){
      const req=route.request(),which=network(req.method(),req.url(),req.isNavigationRequest(),sample);
      if(work&&await work.route(route))return;
      if(demo&&which==='read'&&req.method()==='GET'&&!req.isNavigationRequest()){
        const url=new URL(req.url());
        if(url.origin===site&&url.pathname==='/me.json'){
          // The introductory video otherwise reopens after every click
          // because preference writes are deliberately never forwarded.
          const response=await route.fetch({maxRedirects:0});
          if(!response.ok())return route.fulfill({response});
          const json=await response.json();
          if(json.person?.preferences)json.person.preferences.firstTimeVisitingUserTimesheetApprovals='false';
          return route.fulfill({response,json});
        }
        const json=demo.answer(url);
        if(json)return route.fulfill({json});
        if(/1900000\d{3}/.test(decodeURIComponent(url.href)))return route.abort('blockedbyclient');
      }
      if(exercise&&which==='read'&&req.method()==='GET'){
        const u=new URL(req.url());
        if(u.origin===site&&/^\/projects\/api\/v3\/(?:projects|tasks|tasklists)(?:\/\d+(?:\/(?:project|tasks|tasklists))?)?\.json$/.test(u.pathname)){
          const response=await route.fetch({maxRedirects:0});
          if(!response.ok()||!response.headers()['content-type']?.includes('json'))return route.fulfill({response});
          return route.fulfill({response,json:exercise.transform(await response.text())});
        }
      }
      if(priority?.allow(req))return route.continue();
      if(which==='local')return route.fulfill({json:{STATUS:'OK'}});
      return which==='read'?route.continue():route.abort('blockedbyclient');
    }
    const app=work||(workspace?require('./workspace').workspace(page,demo):adapter(page,sample));
    let steps=0;
    async function snap(){
      if(workspace)return app.snap();
      const box=await app.clip();
      await app.check(box);
      const data=await page.screenshot({type:'jpeg',quality:87,clip:box,caret:'hide'});
      await app.check(box);
      if(data.length>290000)throw Error('Oversize frame');
      return data.toString('base64');
    }
    async function perform({op,label,capture,...args}){
      if(op==='trainingPriority'&&priority&&hosted&&steps===1){
        await app.check(await app.clip());
        return priority.apply(args);
      }
      if(op==='open'){
        steps=0;
        await app.start();
      }else if(op!=='act'||++steps>(workspace?9:7))throw Error('Unsupported browser operation');
      const frames=[];
      let pointer;
      if(op==='act'){
        const {targets,box}=await app.controls();
        const action=targets.get(label);
        if(!action)throw Error('Control not visible');
        await app.check(box);
        const {x,y,el,pointOnly}=action;
        pointer={x,y,pointOnly,terminal:action.terminal};
        await page.mouse.move(box.x+x,box.y+y,{steps:6});
        if(action.reveal)await el.scrollIntoViewIfNeeded({timeout:2000});
        else if(workspace&&!pointOnly)await app.click(action,label);
        else if(workspace)await page.mouse.move(1,1);
        else if(!pointOnly)await el.click({timeout:2300});
        // Record the actual transition, not just an illustration of it.
        if(capture){
          for(let i=0;i<(workspace?1:6);i++){
            await wait(65);
            try{frames.push(await snap());}catch(e){if(e.message!=='Loading training view')throw e;}
          }
          if(!frames.length)frames.push(await snap());
        }else await wait(900);
        if(!workspace)await app.settle(label);
        await wait(400);
      }
      const {view,targets}=await app.controls();
      const still=await snap();
      // Coordinates only. Keep locator objects inside this process.
      const positions=Object.fromEntries([...targets].map(([key,{x,y}])=>[key,{x,y}]));
      if(workspace){
        for(const pos of [...Object.values(positions),pointer].filter(Boolean)){
          pos.x=Math.round(pos.x*.8);pos.y=Math.round(pos.y*.8);
        }
      }
      return {view,options:[...targets.keys()],positions,still,pointer,frames,
        ...(workspace&&app.example()?{example:app.example()}:{})};
    }
    return {perform,close:()=>ctx.close(),signedOut:()=>page.url().startsWith(site+'/launchpad/login')||page.url().startsWith('chrome-error:')};
  }catch(e){await ctx.close();throw e;}
}
module.exports={launch};
