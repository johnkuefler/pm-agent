'use strict';

// Only a human signs in. Never record or export this interactive session.
const {profile,site,training}=require('./settings');
const {chromium}=require('playwright-core');
(async()=>{
  const ctx=await chromium.launchPersistentContext(profile,{channel:'chrome',headless:false,
    viewport:null,acceptDownloads:false,args:['--disable-background-mode','--no-first-run']});
  const page=ctx.pages()[0]||await ctx.newPage();
  await page.goto(site+'/app/projects/'+training,{waitUntil:'domcontentloaded',timeout:45000});
  console.log('Training sign-in window opened');
  await new Promise(resolve=>ctx.once('close',resolve));
})().catch(()=>{console.error('Could not open sign-in. Close any other Nora training windows first.');process.exit(1);});
