'use strict';

const {randomUUID}=require('node:crypto');
const {target,request,publicSession}=require('./public-web');

// Only an operator can specify the destination and sign in. A DM, web
// page or model cannot trigger a new password submission or add a URL.
function policy(input) {
  const {label,email,password,pages,actors,login,submit}=input;
  if(typeof label!=='string'||!/^[a-zA-Z0-9][a-zA-Z0-9 ._-]{0,46}$/.test(label)||!Array.isArray(pages)||!pages.length||pages.length>8||
    !Array.isArray(actors)||!actors.length||actors.length>20||actors.some(a=>!/^T[A-Z0-9]+:[UW][A-Z0-9]+$/.test(a))||
    typeof email!=='string'||!email||email.length>254||/[:\r\n]/.test(email)||
    typeof password!=='string'||!password||password.length>512||/[\r\n]/.test(password))throw Error('Invalid account');
  const origin=target(pages[0]).origin;
  const exact=pages.map(raw=>{
    const u=target(raw);
    if(u.origin!==origin||u.search||raw.includes('#')||u.pathname.includes('%'))throw Error('Invalid page');
    return u.href;
  });
  if(login){
    const u=new URL(login);
    if(u.origin!==origin||u.username||u.password||u.search||u.hash||!/^\/[a-zA-Z0-9/_-]+$/.test(u.pathname)||
      !/(?:^|\/)(?:login|sign-in|signin)\/?$/.test(u.pathname))throw Error('Invalid login');
  }
  if(submit&&!exact.includes(target(submit).href))throw Error('Unapproved form destination');
  return {label,origin,pages:exact,actors,submit:submit?target(submit).href:null,grant:randomUUID(),state:'approved',enabled:true};
}

async function credentials(html,login,makeBrowser) {
  const ctx=await makeBrowser();
  try{
    const page=await ctx.newPage();
    await page.route('**/*',r=>r.abort());
    await page.setContent('<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; form-action \'none\'">'+html,
      {waitUntil:'domcontentloaded',timeout:6500});
    const form=await page.evaluate(()=>{
      const forms=[...document.forms].filter(f=>f.querySelector('input[type=password]'));
      if(forms.length!==1||document.querySelector('base,[formaction],[formmethod],iframe,[autocomplete=one-time-code]'))return;
      const f=forms[0],inputs=[...f.elements].filter(i=>!i.disabled&&i.name&&i.type!=='submit');
      const users=inputs.filter(i=>['text','email'].includes(i.type)),passwords=inputs.filter(i=>i.type==='password');
      if(f.method!=='post'||f.enctype!=='application/x-www-form-urlencoded'||users.length!==1||passwords.length!==1||
        !users[0].getClientRects().length||!passwords[0].getClientRects().length||inputs.length>12||
        new Set(inputs.map(i=>i.name)).size!==inputs.length||inputs.some(i=>!['text','email','password','hidden'].includes(i.type)||
        i.name.length>100||i.value.length>4096))return;
      return {action:f.getAttribute('action'),user:users[0].name,pass:passwords[0].name,
        hidden:inputs.filter(i=>i.type==='hidden').map(i=>[i.name,i.value])};
    });
    if(!form||new URL(form.action||login,login).href!==login)throw Error('Unsupported login');
    return form;
  }finally{await ctx.close();}
}

async function enroll(input,get=request,parse=credentials) {
  const account=policy(input);
  const cookies=new Map();
  let challenge;
  const session={origin:account.origin,capture(lines,scheme){
    challenge=scheme;
    for(const line of lines){
      const first=line.split(';')[0],i=first.indexOf('=');
      if(i>0&&/^[\w.-]+$/.test(first.slice(0,i))&&/^[\x21-\x7e]+$/.test(first))cookies.set(first.slice(0,i),first);
    }
    this.cookie=[...cookies.values()].join('; ');
  }};
  const first=new URL(account.pages[0]);
  if(input.login){
    const url=new URL(input.login);
    // The first page must actually require the login. A generic 200 page
    // or a pre-login cookie alone cannot demonstrate account access.
    const before=await get(first,null,false);
    if(!([401,403].includes(before.status)||
      [301,302,303,307,308].includes(before.status)&&before.location&&
      new URL(before.location,first).origin===url.origin&&new URL(before.location,first).pathname===url.pathname||
      before.status===200&&/<input\b[^>]*type\s*=\s*["']?password\b/i.test(before.html||'')))throw Error('Sign-in requirement unverified');
    const start=await get(url,null,false,session);
    if(start.status!==200||!start.html)throw Error('Login page unavailable');
    const fields=await parse(start.html,url.href,()=>require('./chrome').browser(undefined,true));
    const body=new URLSearchParams(fields.hidden);
    body.set(fields.user,input.email);body.set(fields.pass,input.password);
    const result=await get(url,body.toString(),false,session);
    if(![200,302,303].includes(result.status)||!session.cookie ||
      (result.location&&new URL(result.location,url).origin!==url.origin))throw Error('Sign-in incomplete');
    account.cookie=session.cookie;
  }else{
    const probe=await get(first,null,false,session);
    if(probe.status!==401||!/^Basic\b/i.test(challenge||''))throw Error('Basic authentication required');
    account.basic=Buffer.from(input.email+':'+input.password).toString('base64');
  }
  const check=await get(first,null,false,account);
  if(check.status!==200||!check.html||/type\s*=\s*["']?password|one-time-code|captcha/i.test(check.html))throw Error('Sign-in incomplete');
  return {...account,checked:new Date().toISOString()};
}

function valid(store,grant,actor) {
  const entry=store.read()[grant];
  return !!(entry?.state==='approved'&&entry.enabled&&entry.grant===grant&&entry.actors.includes(actor));
}

async function openSite(store,cmd,get=request,open=publicSession) {
  const urls=cmd.urls.map(raw=>target(raw));
  const sites=Object.values(store.read()).filter(a=>a.state==='approved'&&urls.some(u=>u.origin===a.origin));
  if(!sites.length){
    if(cmd.grant)throw Error('Expired grant');
    return open(cmd.urls);
  }
  const matches=sites.filter(a=>valid(store,a.grant,cmd.viewer)&&urls.every(u=>a.pages.includes(u.href)));
  if(matches.length!==1||cmd.grant&&cmd.grant!==matches[0].grant)throw Error('Site access required');
  const a=matches[0];
  const current=()=>valid(store,a.grant,cmd.viewer);
  const session=await open(cmd.urls,{get:async(u,body)=>{
    if(!current()||!a.pages.includes(u.href)||body&&(!cmd.grant||a.submit!==u.href))throw Error('Outside approved pages');
    const result=await get(u,body,false,a);
    if(!current()||result.location||!body&&result.status!==200)throw Error('Access unavailable');
    return result;
  }});
  return {close:()=>session.close(),async perform(action){
    if(!current())throw Error('Grant revoked');
    const result=await session.perform(action);
    if(!current())throw Error('Grant revoked');
    if(action.op==='submitForm')return result;
    // Keep link indexes stable across worker and planner while excluding
    // unapproved URLs. Never send raw private markup or a login to the model.
    result.links.splice(0,result.links.length,...result.links.filter(l=>a.pages.includes(l.url)));
    result.forms.splice(0,result.forms.length,...result.forms.filter(f=>f.destination===a.submit));
    const contents=JSON.stringify(result);
    const sensitive=[a.basic,a.cookie,...(a.cookie||'').split('; ').map(c=>c.slice(c.indexOf('=')+1)).filter(v=>v.length>=5)];
    if(sensitive.some(v=>v&&contents.includes(v))||
      /password|passcode|api key|access token|one.time code|sign in to|log in to|captcha/i.test(contents))throw Error('Protected content');
    return {...result,grant:a.grant};
  }};
}
module.exports={policy,enroll,valid,openSite};
