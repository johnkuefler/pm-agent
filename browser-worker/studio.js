'use strict';
const {target,load,request}=require('./public-web');
const {createHash}=require('node:crypto');
const width=1184,height=620;
// Trust is per entry page. Adding another client-side tool needs a URL,
// never a script, recipe, selector or credentials from a conversation.
const defaults=['https://todomvc.com/examples/react/dist/','https://markdownlivepreview.com/'];
function entry(raw){
  const u=target(raw);
  if(u.search||raw.includes('#')||u.href.length>300||!/^\/[a-zA-Z0-9_./-]*$/.test(u.pathname))throw Error('Use a public page without parameters');
  return u.href;
}
async function freeze(raw,get=request,grants=(process.env.NORA_DEMO_PAGES||'').split(',')){
  const url=entry(raw),home=await load(url,get);
  if(entry(home.url)!==url||!/^text\/html/i.test(home.type))throw Error('Unexpected page');
  const scripts=[...defaults,...grants].includes(url);
  const assets=new Map();
  // Only fetch static assets referenced in the initial HTML. After this
  // point no actor, input, screenshot or executable can initiate a fetch.
  const links=new Set();
  for(const [tag,src] of home.html.matchAll(/<(?:script|link)\s[^>]*?\b(?:src|href)=["']([^"']+)["'][^>]*>/gi)){
    if(links.size>=16)break;
    try{
      const u=target(new URL(src,url).href);
      if(u.origin!==new URL(url).origin||!/^(\?v=[a-z0-9.-]{1,22})?$/i.test(u.search))continue;
      if(/^<link\b/i.test(tag)?/\.css$/.test(u.pathname):scripts&&/\.m?js$/.test(u.pathname))links.add(u.href);
    }catch{}
  }
  let size=0;
  await Promise.all([...links].map(async href=>{
    const asset=await get(new URL(href),undefined,true).catch(()=>null);
    if(!asset?.html||asset.status!==200)return;
    const css=new URL(href).pathname.endsWith('.css');
    if(!(css?/^text\/css\b/i:/^(application|text)\/javascript\b/i).test(asset.type))return;
    if((size+=asset.html.length)>7000000)throw Error('Asset budget');
    assets.set(href,{body:asset.html,contentType:css?'text/css':'text/javascript'});
  }));
  const policy="default-src 'none'; script-src "+(scripts?"'self' 'unsafe-inline'":"'none'")+"; style-src 'self' 'unsafe-inline'; img-src data:; object-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'; connect-src 'none'; worker-src 'none'";
  assets.set(url,{body:home.html,contentType:'text/html; charset=utf-8',headers:{'Content-Security-Policy':policy,'Referrer-Policy':'no-referrer'}});
  return {url,assets,scripts};
}
const point=(x,y)=>Number.isInteger(x)&&x>=0&&x<width&&Number.isInteger(y)&&y>=0&&y<height;
const keys=['Enter','Escape','Tab','ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Space','Backspace','Delete','Home','End','Control+a','Control+b','Control+i','Control+z'];
function validate(a){
  if(!a||!point(a.x,a.y)||!['click','double','hover','type','enter','key','drag','scroll','point'].includes(a.verb)||
    a.verb==='drag'&&!point(a.endX,a.endY)||a.verb==='key'&&!keys.includes(a.value)||
    a.verb==='scroll'&&!['up','down'].includes(a.value))throw Error('Unknown interaction');
  if(['type','enter'].includes(a.verb)&&(!a.value||typeof a.value!=='string'||a.value.length>400||
    /[<@\\{}\x00-\x09\x0b-\x1f$]|https?:|www\.|\b(?:password|secret|apikey|token|billing|account|payroll)\b/i.test(a.value)))throw Error('Invalid example');
}
async function open(bundle){
  const ctx=await require('./chrome').browser(undefined,true,false,bundle.scripts);
  try{
    const page=await ctx.newPage();
    await page.setViewportSize({width,height});
    page.setDefaultTimeout(2800);
    ctx.on('page',p=>{if(p!==page)p.close().catch(()=>{});});
    await ctx.routeWebSocket('**/*',s=>s.close());
    let initial=true;
    await ctx.route('**/*',async r=>{
      const q=r.request(),asset=bundle.assets.get(q.url());
      if(q.method()!=='GET'||!asset||q.isNavigationRequest()&&(!initial||q.url()!==bundle.url||q.frame()!==page.mainFrame()))return r.abort();
      if(q.isNavigationRequest())initial=false;
      return r.fulfill(asset);
    });
    await page.goto(bundle.url,{waitUntil:'domcontentloaded',timeout:8500});
    await page.waitForTimeout(550);
    async function observe(){
      if(page.url().split('#')[0]!==bundle.url)throw Error('Page changed');
      const data=await page.evaluate(()=>{
        if(document.querySelector('input[type=password],input[autocomplete*="cc-"],meta[http-equiv=refresh i]'))return null;
        const controls=[];
        for(const el of document.querySelectorAll('input,textarea,button,select,[role],a[href],[contenteditable],summary,canvas,label,.ace_editor')){
          if(controls.length===60)break;
          const b=el.getBoundingClientRect();
          const x=Math.floor((Math.max(0,b.left)+Math.min(innerWidth,b.right))/2);
          const y=Math.floor((Math.max(0,b.top)+Math.min(innerHeight,b.bottom))/2);
          if(b.width<4||b.height<4||!el.contains(document.elementFromPoint(x,y)))continue;
          controls.push({x,y,type:el.isContentEditable||el.matches('.ace_editor')?'editor':el.getAttribute('role')||el.type||el.tagName,label:(el.getAttribute('aria-label')||el.placeholder||el.title||el.innerText||'').trim().slice(0,75),
            ...(el===document.activeElement?{focused:true}:{}),
            ...(el.type==='checkbox'?{checked:el.checked}:{}),...(el.matches('input,textarea')?{value:el.value.slice(0,400)}:{})});
        }
        return {controls,content:document.body.innerText.slice(0,3500),scroll:Math.round(scrollY)};
      });
      if(!data||!data.content.trim()&&!data.controls.length)throw Error('No visible interface');
      const still=await page.screenshot({type:'jpeg',quality:90,animations:'disabled',caret:'hide'});
      if(still.length>290000)throw Error('Oversize capture');
      return {...data,still:still.toString('base64'),revision:createHash('sha256').update(JSON.stringify(data)).digest('hex')};
    }
    async function act(a){
      validate(a);
      const {verb,x,y,value}=a;
      const m=page.mouse;
      if(verb!=='key'&&verb!=='point')await m.move(x,y);
      if(verb==='click'||verb==='double')await m.click(x,y,{clickCount:verb==='double'?2:1});
      if(verb==='type'||verb==='enter'){
        await m.click(x,y);
        if(!await page.evaluate(()=>document.activeElement.matches('textarea,input:not([type]),input[type=text],input[type=search],input[type=number]')||document.activeElement.isContentEditable))throw Error('Expected an editor');
        await page.keyboard.press('Control+a');
        await page.keyboard.insertText(value);
        if(verb==='enter')await page.keyboard.press('Enter');
      }
      if(verb==='key')await page.keyboard.press(value);
      if(verb==='drag'){await m.down();await m.move(a.endX,a.endY,{steps:12});await m.up();}
      if(verb==='scroll')await m.wheel(0,value==='down'?380:-380);
      await page.waitForTimeout(350);
      return observe();
    }
    return {observe,act,close:()=>ctx.close()};
  }catch(e){await ctx.close();throw e;}
}
async function studio(url,prepare=freeze,start=open){
  const bundle=await prepare(url);
  let active,state,tries=0,steps=0;
  return {close:async()=>{try{await active?.close();}finally{bundle.assets.clear();active=null;state=null;}},
    async perform(cmd){
      if(cmd.op==='studioOpen'&&cmd.url===url&&++tries<=3){
        await active?.close();
        active=await start(bundle);
        steps=0;
        state=await active.observe();
      }else if(cmd.op==='studioAct'&&active&&++steps<=16&&cmd.revision===state.revision){
        if((await active.observe()).revision!==state.revision)throw Error('View changed');
        state=await active.act(cmd.action);
      }else throw Error('Invalid exercise');
      return state;
    }};
}
module.exports={entry,freeze,validate,studio,keys};
