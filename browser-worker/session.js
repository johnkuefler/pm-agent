'use strict';

const {chromium}=require('playwright-core');
const {profile}=require('./settings');
const {network,adapter,samples}=require('./teamwork');
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));

// The browser process owns its local profile. A job may ask for a visible
// control by name. It cannot address another site or extract session data.
async function launch(key) {
  if(!Object.hasOwn(samples,key))throw Error('Unknown training space');
  const sample=samples[key];
  const ctx=await chromium.launchPersistentContext(profile,{channel:'chrome',headless:true,
    env:Object.fromEntries(['PATH','SystemRoot','USERPROFILE','LOCALAPPDATA','APPDATA','TEMP','TMP','HOME','LANG','DISPLAY'].filter(k=>process.env[k]).map(k=>[k,process.env[k]])),
    viewport:{width:1440,height:870},serviceWorkers:'block',acceptDownloads:false,permissions:[],
    args:['--disable-background-mode','--disable-extensions']});
  try{
    const page=ctx.pages()[0]||await ctx.newPage();
    ctx.on('page',tab=>{if(tab!==page)tab.close().catch(()=>{});});
    page.setDefaultTimeout(2200);
    await ctx.routeWebSocket('**/*',ws=>ws.close());
    await ctx.route('**/*',route=>{
      const req=route.request(),which=network(req.method(),req.url(),req.isNavigationRequest(),sample);
      if(which==='local')return route.fulfill({json:{STATUS:'OK'}});
      return which==='read'?route.continue():route.abort('blockedbyclient');
    });
    const app=adapter(page,sample);
    let steps=0;
    async function snap(){
      const box=await app.clip();
      await app.check(box);
      const data=await page.screenshot({type:'jpeg',quality:87,clip:box,caret:'hide'});
      await app.check(box);
      if(data.length>290000)throw Error('Oversize frame');
      return data.toString('base64');
    }
    async function perform({op,label,capture}){
      if(op==='open'){
        steps=0;
        await app.start();
      }else if(op!=='act'||++steps>7)throw Error('Unsupported browser operation');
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
        if(!pointOnly)await el.click({timeout:2300});
        // Record the actual transition, not just an illustration of it.
        if(capture){
          for(let i=0;i<6;i++){
            await wait(65);
            try{frames.push(await snap());}catch(e){if(e.message!=='Loading training view')throw e;}
          }
          if(!frames.length)frames.push(await snap());
        }else await wait(900);
        await wait(400);
      }
      const {view,targets}=await app.controls();
      const still=await snap();
      return {view,options:[...targets.keys()],still,pointer,frames};
    }
    return {perform,close:()=>ctx.close()};
  }catch(e){await ctx.close();throw e;}
}
module.exports={launch};
