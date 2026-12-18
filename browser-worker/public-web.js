'use strict';

// Chromium never has network access or an account in this mode. Resolve
// before every hop, connect to the checked address and keep TLS host checks.
const dns=require('node:dns').promises;
const https=require('node:https');
const ip=require('ipaddr.js');
const {createHash}=require('node:crypto');
const digest=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const privatePath=/\b(?:logout|logoff|signout|unsubscribe|optout|activate|revoke|delete|remove|confirm|callback|reset|invite|checkout|password|login|signin|pay|oauth|auth|session|webhook|jwt|secret|signature|token|apikey|api_key|access_token|credential|download|redirect|authorize|magic-link)\b/i;
function target(raw){
  if(typeof raw!=='string'||raw.length>950||/[\s\\<>|@]/.test(raw))throw Error('Invalid link');
  const u=new URL(raw);
  u.hash='';
  if(u.protocol!=='https:'||u.username||u.password||u.port||!/^([a-z0-9-]+\.)+[a-z]{2,}$/.test(u.hostname)||
      /(^|\.)(?:internal|local|localhost|home|lan|localhost\.localdomain|railway\.app|railway\.internal|teamwork\.com|slack\.com|atlassian\.net|googleusercontent\.com)$/.test(u.hostname)&&u.hostname!=='support.teamwork.com'||
      /(?:%25|%2f|%5c|%00|%0[ad])/i.test(u.pathname+u.search)||
      privatePath.test(decodeURIComponent(u.pathname+u.search).replace(/[_-]/g,' '))||
      /[a-zA-Z0-9_-]{42,}|[:@\\<>|\x00-\x1f]/.test(decodeURIComponent(u.pathname+u.search)))throw Error('Unsupported destination');
  return u;
}
async function address(host,lookup=dns.lookup){
  const records=await lookup(host,{all:true,family:4});
  if(!records.length||records.some(r=>!ip.IPv4.isValid(r.address)||ip.parse(r.address).range()!=='unicast'||
    /^192\.0\.0\.|^192\.88\.99\.|^198\.(18|19)\./.test(r.address)))throw Error('Non-public address');
  return records[0].address;
}
async function request(u,body,asset=false,session){
  const host=await address(u.hostname);
  const headers={Accept:'text/html, application/xhtml+xml, text/plain','Accept-Encoding':'identity',
    'User-Agent':'Nora/1.0 (LimeLight Marketing staff browser)'};
  if(session){
    if(u.origin!==session.origin)throw Error('Wrong origin');
    if(session.basic)headers.Authorization='Basic '+session.basic;
    if(session.cookie)headers.Cookie=session.cookie;
    if(body)headers.Origin=u.origin;
  }
  if(asset)headers.Accept='text/css, text/javascript, application/javascript';
  if(body)Object.assign(headers,{'Content-Type':'application/x-www-form-urlencoded','Content-Length':Buffer.byteLength(body)});
  return new Promise((resolve,reject)=>{
    const req=https.request({hostname:host,servername:u.hostname,agent:false,headers:{...headers,Host:u.hostname},
      path:u.pathname+u.search,method:body?'POST':'GET',signal:AbortSignal.timeout(8500)},res=>{
      const status=res.statusCode,type=res.headers['content-type']||'',location=res.headers.location;
      if(session?.capture)session.capture(res.headers['set-cookie']||[],res.headers['www-authenticate']);
      const allowed=asset?/^(text\/css|(?:text|application)\/javascript)\b/i:/^((text\/(html|plain))|application\/xhtml\+xml)\b/i;
      if(body||status!==200||!allowed.test(type)||res.headers['content-disposition']?.includes('attachment')){
        res.destroy();resolve({status,location});return;
      }
      let length=0;const chunks=[];
      res.on('data',part=>{
        length+=part.length;
        if(length>(asset?7000000:2500000)){res.destroy();reject(Error('Page too large'));return;}
        chunks.push(part);
      }).on('error',reject).on('end',()=>resolve({status,type,html:Buffer.concat(chunks).toString('utf8')}));
    });
    req.on('error',reject);req.end(body);
  });
}
async function load(raw,get=request){
  let url=target(raw);
  const host=url.hostname.replace(/^www\./,'');
  for(let i=0;i<4;i++){
    const r=await get(url);
    if(r.status===200&&r.html)return {...r,url:url.href};
    if(![301,302,303,307,308].includes(r.status)||!r.location)break;
    url=target(new URL(r.location,url).href);
    if(url.hostname.replace(/^www\./,'')!==host)break;
  }
  throw Error('Page unavailable');
}
const unsafeField=/password|secret|token|auth|verify|captcha|e-mail|recipient|mail|contact|publish|payment|billing|card|ssn|credit|bank|routing|file|upload|sms|phone|message|publish|delete|order|account|login|invite|permission|subscribe|transfer/i;
function cleanForm(form,base){
  try{
    const destination=target(new URL(form.action||base,base).href);
    if(destination.origin!==new URL(base).origin||destination.search||form.method!=='post'||!form.submit||/[<>@*_~`|\u200b-\u200f\u202a-\u202e]/.test(form.submit)||
       /[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(form.submit)||form.fields.length<1||form.fields.length>8||unsafeField.test(destination.pathname)||unsafeField.test(JSON.stringify(form)))return;
    if(new Set(form.fields.map(f=>f.name)).size!==form.fields.length||
       form.fields.some(f=>!/^[A-Za-z][A-Za-z0-9_-]{0,48}$/.test(f.name)||!['text','number','date','textarea','url'].includes(f.type)||
         !f.label||f.label.length>90||f.value||/[<>\r\n@]/.test(f.label)))return;
    const schema={destination:destination.href,fields:form.fields.map(({name,type,label})=>({name,type,label})),submit:form.submit};
    return {...schema,fingerprint:digest(schema)};
  }catch{return;}
}
async function publicSession(first,{get=request,makeBrowser=()=>require('./chrome').browser(undefined,true)}={}){
  if(first.length<1||first.length>3)throw Error('Request limit');
  let state,visits=0,submitted=false;
  const origins=new Set(first.map(x=>target(x).hostname.replace(/^www\./,'')));
  const ctx=await makeBrowser();
  async function view(raw){
    if(++visits>6||!origins.has(target(raw).hostname.replace(/^www\./,'')))throw Error('Outside scope');
    const {html,url,type}=await load(raw,get);
    const page=await ctx.newPage();
    try{
      // Styles, scripts, frames, refreshes and subresources cannot initiate
      // network requests. The only side effect is the separate approved POST.
      await page.route('**/*',r=>r.abort());
      await page.setContent('<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; form-action \'none\'; base-uri \'none\'">'+
        (type.startsWith('text/plain')?'<pre>'+html.replaceAll('&','&amp;').replaceAll('<','&lt;')+'</pre>':html),
        {waitUntil:'domcontentloaded',timeout:6500});
      const observed=await page.evaluate(()=>{
        if(document.querySelector('input[type=password],meta[http-equiv=refresh i]'))return null;
        const originalForms=[...document.forms].slice(0,8);
        for(const el of document.querySelectorAll('script,style,template,iframe,svg,[hidden],[aria-hidden=true]'))if(!el.closest('form')&&!el.querySelector('form')&&!el.matches('input,button,textarea,select'))el.remove();
        const norm=t=>String(t||'').trim().replace(/\s+/g,' ');
        const links=[...document.querySelectorAll('a[href]')].slice(0,250).map(a=>[norm(a.innerText).slice(0,96),a.getAttribute('href')]);
        const forms=originalForms.map(f=>{
          const controls=[...f.elements],buttons=controls.filter(e=>e.type==='submit');
          if(f.hidden||f.closest('[hidden],[aria-hidden=true]')||buttons.length!==1||buttons[0].name||controls.some(e=>e.disabled||!e.getClientRects().length||e.closest('[hidden],[aria-hidden=true]')||e.hasAttribute('formaction')||e.hasAttribute('formmethod'))||
             f.enctype!=='application/x-www-form-urlencoded')return null;
          return {action:f.getAttribute('action'),method:f.method,submit:norm(buttons[0].innerText||buttons[0].value).slice(0,80),
            fields:controls.filter(e=>e.type!=='submit').map(e=>({name:e.name,value:e.value,type:e.type,label:norm(e.labels?.[0]?.innerText||e.placeholder||e.name)}))};
        }).filter(Boolean);
        const main=document.querySelector('main,article,[role=main]')||document.body;
        return {title:norm(document.title).slice(0,140),text:main.innerText.replace(/\n{3,}/g,'\n\n').trim().slice(0,45000),links,forms};
      });
      if(!observed||!observed.text)throw Error('No public content');
      const links=new Map();
      for(const [label,href] of observed.links){
        if(!label||!href||href.startsWith('#'))continue;
        try{
          const link=target(new URL(href,url).href);
          if(origins.has(link.hostname.replace(/^www\./,''))&&link.href!==url)links.set(link.href,label);
        }catch{}
      }
      const forms=observed.forms.map(f=>cleanForm(f,url)).filter(Boolean);
      state={url,title:observed.title,text:observed.text,links:[...links].slice(0,80).map(([url,label])=>({url,label})),forms};
      return state;
    }finally{await page.close();}
  }
  return {close:()=>ctx.close(),async perform(cmd){
    if(cmd.op==='webStart'&&!state)return view(first[0]);
    if(cmd.op==='webNext'&&state){
      const next=[...first,...state.links.map(l=>l.url)][cmd.index];
      if(!Number.isInteger(cmd.index)||!next)throw Error('Unknown link');
      return view(next);
    }
    if(cmd.op==='submitForm'&&state&&!submitted&&visits===1&&cmd.approved===true){
      submitted=true;
      const form=state.forms.find(f=>f.fingerprint===cmd.fingerprint);
      if(!form||state.url!==cmd.page||form.destination!==cmd.destination||
         !Array.isArray(cmd.values)||form.fields.length!==cmd.values.length)throw Error('Form changed');
      const params=new URLSearchParams();
      for(const [i,f] of form.fields.entries()){
        const value=cmd.values[i];
        if(typeof value!=='string'||!value.trim()||value.length>180||/[\\<>@\r\n$]/.test(value)||unsafeField.test(value))throw Error('Invalid field');
        params.append(f.name,value);
      }
      const result=await get(target(form.destination),params.toString());
      return {accepted:result.status>=200&&result.status<300,status:result.status};
    }
    throw Error('Unsupported web command');
  }};
}
module.exports={target,address,load,request,publicSession,cleanForm};
