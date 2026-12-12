'use strict';

// Authentication has its own short-lived context. This module exposes no
// pages, screenshots, account details, or form controls to the planner.
const {site,training,hosted}=require('./settings');
const {browser}=require('./chrome');
const home=site+'/app/projects/'+training;
const login=site+'/launchpad/login';
const otpSelector='input[autocomplete="one-time-code"],input[name="code"],input[inputmode="numeric"],input[maxlength="6"],input[type="tel"]';

async function signIn({email,password}){
  if(!hosted)throw Error('Hosted browser required');
  const ctx=await browser();
  let timer;
  async function close(){clearTimeout(timer);await ctx.close().catch(()=>{});}
  try{
    const page=await ctx.newPage();
    page.setDefaultTimeout(8000);
    await ctx.routeWebSocket('**/*',ws=>ws.close());
    await ctx.route('**/*',route=>{
      const req=route.request(),url=new URL(req.url());
      if(url.origin===site||(!req.isNavigationRequest()&&req.method()==='GET'&&
        url.origin==='https://cdn-lightspeed.teamwork.com'))return route.continue();
      return route.abort('blockedbyclient');
    });
    await page.goto(home,{waitUntil:'domcontentloaded',timeout:12000});
    await page.locator('#loginemail').waitFor({timeout:22000});
    if(!page.url().startsWith(login+'/'))throw Error('Login page unavailable');
    await page.locator('#loginemail').fill(email);
    await page.locator('#loginpassword').fill(password);
    await page.getByRole('button',{name:'Log in',exact:true}).click();
    const code=page.locator(otpSelector).filter({visible:true}).first();
    async function inspect(allowMfa){
      for(let i=0;i<40;i++){
        await page.waitForTimeout(250);
        const url=page.url();
        if(url.startsWith(site+'/app/')){
          const session=await ctx.storageState();
          session.origins=session.origins.filter(o=>o.origin===site);
          await close();
          return {session};
        }
        if(allowMfa&&url.startsWith(site+'/launchpad/')&&await code.isVisible()){
          timer=setTimeout(close,120000);
          return {close,verify:async value=>{
            try{
              if(!page.url().startsWith(site+'/launchpad/'))throw Error('Challenge closed');
              await code.fill(value);
              await code.press('Enter');
              return await inspect(false);
            }finally{await close();}
          }};
        }
      }
      throw Error('Sign-in incomplete');
    }
    return await inspect(true);
  }catch{await close();throw Error('Teamwork sign-in required');}
}
module.exports={signIn};
