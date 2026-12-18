'use strict';

// Run on the operator's computer with Nora's production environment. Never
// expose a reusable Google grant, an operator endpoint or a public picker URL.
const {Client}=require('pg');
const http=require('node:http');
const {randomBytes}=require('node:crypto');
const {timingSafeEqual}=require('node:crypto');

const account='nora@limelightmarketing.com';
function fileId(input) {
  const url=new URL(input);
  if (url.protocol!=='https:' || url.username || url.password || url.port) throw Error('url');
  const path=url.hostname==='docs.google.com' ? /^\/(?:document|spreadsheets|presentation)\/(?:u\/\d+\/)?d\/([\w-]{20,180})(?:\/|$)/ :
    url.hostname==='drive.google.com' ? /^\/file\/d\/([\w-]{20,180})(?:\/|$)/ : null;
  const id=path?.exec(url.pathname)?.[1];
  if (!id) throw Error('file');
  return id;
}
async function session(env) {
  if (!env.DATABASE_PUBLIC_URL || !env.GOOGLE_OAUTH_CLIENT_SECRET || !/^\d+-/.test(env.GOOGLE_OAUTH_CLIENT_ID)) throw Error('configuration');
  const client=new Client({connectionString:env.DATABASE_PUBLIC_URL,connectionTimeoutMillis:6000,ssl:{rejectUnauthorized:false}});
  let grant;
  try {
    await client.connect();
    await client.query('BEGIN READ ONLY');
    const {rows}=await client.query("SELECT value->>'oauth_refresh_token' AS token FROM app_state WHERE key='calendar' AND value->>'google_email'=$1",[account]);
    if (!rows[0]?.token) throw Error('account');
    const r=await fetch('https://oauth2.googleapis.com/token',{method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),
      body:new URLSearchParams({client_id:env.GOOGLE_OAUTH_CLIENT_ID,client_secret:env.GOOGLE_OAUTH_CLIENT_SECRET,
        grant_type:'refresh_token',refresh_token:rows[0].token})});
    grant=await r.json();
  } finally { await client.end(); }
  const scopes=String(grant.scope).split(' ');
  if (!grant.access_token || !scopes.includes('https://www.googleapis.com/auth/drive.file') ||
      scopes.some(s=>!['openid','email','https://www.googleapis.com/auth/userinfo.email','https://www.googleapis.com/auth/calendar.events.readonly',
        'https://www.googleapis.com/auth/calendar.events','https://www.googleapis.com/auth/calendar.events.freebusy',
        'https://www.googleapis.com/auth/drive.file'].includes(s))) throw Error('scope');
  const headers={Authorization:'Bearer '+grant.access_token};
  const identity=await fetch('https://www.googleapis.com/oauth2/v2/userinfo',{headers,redirect:'error',signal:AbortSignal.timeout(9000)}).then(r=>r.json());
  if (identity.email!==account || !identity.verified_email) throw Error('identity');
  return {headers,token:grant.access_token,project:env.GOOGLE_OAUTH_CLIENT_ID.split('-')[0]};
}

async function check(id,headers) {
  const result=await fetch('https://www.googleapis.com/drive/v3/files/'+id+'?supportsAllDrives=true&fields=id,trashed,isAppAuthorized,capabilities(canEdit)',
    {headers,redirect:'error',signal:AbortSignal.timeout(10000)});
  if(result.status===404)return false;
  if(!result.ok)throw Error('drive');
  const file=await result.json();
  if (file.id!==id||file.trashed||!file.isAppAuthorized)return false;
  console.log('Verified Google Drive access as '+account+'. Role: '+(file.capabilities?.canEdit?'editor':'reader')+'.');
  return true;
}

function page(id,project) {
  if (!/^[\w-]{20,180}$/.test(id) || !/^\d+$/.test(project)) throw Error('picker');
  return `<!doctype html><html lang="en"><meta charset="utf-8"><title>Nora | Approve one file</title>
  <style>body{font:17px/1.5 system-ui;color:#103342;background:#f5f8f7;max-width:680px;margin:10vh auto;padding:24px}
  main{background:white;border:1px solid #d5e5df;padding:32px;border-radius:14px}code{overflow-wrap:anywhere}
  button{padding:13px 18px;background:#124c4d;color:white;font:inherit;border:0;border-radius:6px}button:disabled{opacity:.55}</style>
  <main><h1>Authorize one Drive file</h1>
  <p>Check that you’re signed in as <b>${account}</b>. Confirm the file name in Google Picker before selecting it.</p>
  <p>Requested file<br><code>${id}</code></p>
  <button disabled id="start">Choose file in Google Drive</button>
  <p id="result" role="status">Loading Google Picker…</p></main>
  <script src="https://apis.google.com/js/api.js"></script><script>
  (function(){
    const key=location.hash.slice(1);
    history.replaceState(null,'','/');
    const result=document.getElementById('result'),button=document.getElementById('start');
    gapi.load('picker',function(){
      result.textContent='Only the requested file is shown. Cancel if the file or account is wrong.';
      button.disabled=false;
      button.onclick=async function(){
        button.disabled=true;
        try {
          const r=await fetch('/select',{method:'POST',headers:{'X-Setup':key}});
          if(!r.ok) throw new Error();
          const token=await r.text();
          const view=new google.picker.DocsView(google.picker.ViewId.DOCS);
          view.setFileIds('${id}').setMode(google.picker.DocsViewMode.LIST);
          const picker=new google.picker.PickerBuilder().setAppId('${project}')
            .setOAuthToken(token).setOrigin(location.origin).addView(view)
            .setMaxItems(1).setTitle('Nora AI · Confirm one file')
            .disableFeature(google.picker.Feature.MULTISELECT_ENABLED)
            .enableFeature(google.picker.Feature.NAV_HIDDEN)
            .setCallback(function(data){
              if(data.action==='picked'||data.action==='cancel'){
                result.textContent=data.action==='picked'&&data.docs.length===1&&data.docs[0].id==='${id}'?'File selected. Check the terminal for verified access.':'Selection canceled or invalid.';
                picker.dispose();
              }
            }).build();
          picker.setVisible(true);
        }catch{result.textContent='Setup expired or unavailable. Start a new authorization.'}
      };
    });
  })();
  </script></html>`;
}

async function run(input,verifyOnly) {
  const id=fileId(input);
  const {headers,token,project}=await session(process.env);
  if(await check(id,headers))return;
  if(verifyOnly)throw Error('unavailable');
  const nonce=randomBytes(24).toString('hex');
  const html=page(id,project);
  let host,used=false;
  const server=http.createServer((req,res)=>{
    res.setHeader('Cache-Control','no-store');
    res.setHeader('X-Frame-Options','DENY');
    res.setHeader('Referrer-Policy','strict-origin');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Cross-Origin-Resource-Policy','same-origin');
    if(req.headers.host===host&&!used){
      if(req.method==='GET' && req.url==='/'){
        res.setHeader('Content-Type','text/html; charset=utf-8');
        return res.end(html);
      }
      const proof=Buffer.from(req.headers['x-setup']||'');
      if(req.method==='POST'&&req.url==='/select'&&req.headers.origin==='http://'+host&&
        req.headers['sec-fetch-site']==='same-origin'&& proof.length===nonce.length&&timingSafeEqual(proof,Buffer.from(nonce))){
        used=true;
        res.setHeader('Content-Type','text/plain');
        res.end(token);
        server.close();
        return;
      }
    }
    res.writeHead(403);res.end();
  });
  server.listen(0,'127.0.0.1',()=>{
    host='127.0.0.1:'+server.address().port;
    console.log('Open locally within five minutes. Keep this single-use link private.\nhttp://'+host+'/#'+nonce);
  });
  try {
    const end=Date.now()+300000;
    while(Date.now()<end){
      await new Promise(resolve=>setTimeout(resolve,used?4500:1000));
      if(used && await check(id,headers))return;
    }
    throw Error('expired');
  } finally { if(server.listening)server.close(); }
}
if(require.main===module)run(process.argv[2],process.argv[3]==='--verify-only').catch(()=>{
  console.error('No file access confirmed. Check the URL, account sharing, OAuth and Picker setup.');
  process.exitCode=1;
});
module.exports={fileId,page};
