'use strict';

const {hosted,profile}=require('./settings');

async function browser(state){
  const {chromium}=require('playwright-core');
  const options={headless:true,env:Object.fromEntries(
    ['PATH','SystemRoot','USERPROFILE','LOCALAPPDATA','APPDATA','TEMP','TMP','HOME','LANG','DISPLAY']
      .filter(k=>process.env[k]).map(k=>[k,process.env[k]])),
    args:['--disable-background-mode','--disable-extensions']};
  const prefs={viewport:{width:1440,height:870},serviceWorkers:'block',acceptDownloads:false,permissions:[]};
  if(!hosted)return chromium.launchPersistentContext(profile,{...options,...prefs,channel:'chrome'});
  const processHandle=await chromium.launch({...options,executablePath:'/usr/bin/chromium'});
  try{
    const ctx=await processHandle.newContext({...prefs,storageState:state});
    ctx.once('close',()=>processHandle.close().catch(()=>{}));
    return ctx;
  }catch(e){await processHandle.close();throw e;}
}
module.exports={browser};
