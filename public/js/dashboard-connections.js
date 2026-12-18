'use strict';

const loadConnections=(()=>{
  const el=id=>document.getElementById('nc-'+id);
  const form=el('form'),status=el('status'),list=el('list');
  const siteFields=['pages','actors','login','destination'];
  const fields=['label','email','secret','code',...siteFields];
  let ticket,mode,busy=false;
  const states={approved:'Approved pages · Remove to revoke',saved:'Sign-in needed',connected:'Training project verified',paused:'Paused',challenge:'Code required',
    expired:'Sign-in incomplete',unverified:'Check project access',unavailable:'Could not verify training project',reserved:'Stored only'};
  function close(){form.reset();form.hidden=true;mode=null;}
  function edit(kind){
    close();
    mode=kind;
    const verify=kind==='verify',team=kind==='teamwork',site=kind==='site';
    el('heading').textContent=site?'Approve browser pages':verify?'Complete sign-in':team?'Connect Teamwork':'Store a login';
    el('help').textContent=verify?'Enter the current six-digit code. It is used once.':team?
      'Use the training account for limelightmarketing4.teamwork.com. Saving replaces the current login.':
      site?'Use a dedicated account. Approve up to eight exact pages on one site for the named staff. Nora can analyze the page text and summarize it privately. Supports HTTP Basic or a single same-page login form. Leave the form destination empty for read-only access.':'Use a short label without private details. Saved logins remain inactive.';
    el('email').type=team?'email':'text';
    el('user-label').textContent=team?'Training email':'Username';
    el('submit').textContent=site?'Approve and sign in':verify?'Verify':team?'Save and test':'Store login';
    for(const name of fields){
      const show=siteFields.includes(name)?site:verify?name==='code':name!=='code'&&(name!=='label'||!team);
      el(name).closest('label').hidden=!show;
      el(name).disabled=!show;
      el(name).required=show&&!['login','destination'].includes(name);
    }
    form.hidden=false;
    el(verify?'code':team?'email':'label').focus();
  }
  function render(data){
    ticket=data;
    status.textContent='Hosted browser online';
    list.replaceChildren();
    const team=data.accounts.find(a=>a.id==='teamwork')||{id:'teamwork',label:'Teamwork training'};
    for(const item of [team,...data.accounts.filter(a=>a!==team)]){
      const row=document.createElement('div'),copy=document.createElement('div'),info=document.createElement('div');
      row.className='admin-list-item';row.style.flexWrap='wrap';
      copy.className='admin-list-primary';copy.style.flex='1 0 100%';
      copy.textContent=item.label;
      info.className='admin-list-meta';
      info.textContent=(states[item.state]||'Not connected')+(item.checked?' · '+new Date(item.checked).toLocaleString():'');
      if(item===team)info.append(document.createElement('br'),'Read-only · LimeLight Learn and Website launch');
      const controls=document.createElement('div');
      controls.style.cssText='display:flex;flex-wrap:wrap;gap:6px';
      copy.append(info);row.append(copy,controls);list.append(row);
      function button(title,fn,primary){
        const b=document.createElement('button');
        b.type='button';b.className='btn btn-sm'+(primary?' btn-primary':'');
        b.textContent=title;b.onclick=fn;controls.append(b);
      }
      if(item===team){
        if(item.state==='challenge')button('Enter code',()=>edit('verify'),true);
        if(item.enabled)button('Test',()=>send({action:'test',id:item.id}));
        if(item.state)button(item.enabled?'Pause':'Enable',()=>send({action:item.enabled?'pause':'resume',id:item.id}));
        button(item.state?'Replace login':'Connect Teamwork',()=>edit('teamwork'),!item.state);
      }
      if(item.state)button('Remove',()=>{
        if(confirm('Remove this login and its saved session from Nora?'))send({action:'remove',id:item.id});
      });
    }
    el('site').hidden=el('reserve').hidden=false;
  }
  async function seal(payload){
    const bytes=s=>Uint8Array.from(atob(s),c=>c.charCodeAt(0));
    const text=s=>new TextEncoder().encode(s);
    const key=await crypto.subtle.importKey('spki',bytes(ticket.spki),{name:'RSA-OAEP',hash:'SHA-256'},false,['encrypt']);
    const raw=crypto.getRandomValues(new Uint8Array(32)),iv=crypto.getRandomValues(new Uint8Array(12));
    const aes=await crypto.subtle.importKey('raw',raw,'AES-GCM',false,['encrypt']);
    const wrapped=await crypto.subtle.encrypt({name:'RSA-OAEP'},key,raw);
    const encrypted=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:text('nora:connections:v1')},aes,
      text(JSON.stringify({...payload,nonce:ticket.nonce})));
    return btoa(String.fromCharCode(...new Uint8Array(wrapped),...iv,...new Uint8Array(encrypted)));
  }
  async function health(){
    const summary=el('health'),detail=el('health-detail');
    if(!summary||!detail)return;
    detail.textContent='';
    try{
      const r=await operatorApi('/admin/connections/knowledge');
      if(!r.ok)throw Error();
      const data=await r.json();
      if(!data.updated)throw Error();
      const stale=Date.now()-data.updated>=7200000;
      summary.textContent='Client knowledge · '+(stale?'Directory overdue · ':'')+data.healthy+' healthy · '+data.degraded+' degraded · '+data.failed+' failed';
      detail.textContent=['Directory refreshed '+new Date(data.updated).toLocaleString(),
        data.matched+' of '+data.meetings+' meeting records matched to one client. Attendance is checked separately.',
        data.enrolled+' Zoom accounts enrolled for history. '+data.covered+' attendance records include an enrolled account.',
        ...data.problems.map(p=>p.name+' · '+p.state+(p.next?' · next check '+new Date(p.next).toLocaleTimeString():''))].join('\n');
    }catch{summary.textContent='Client knowledge unavailable';}
  }
  async function approvals(){
    const panel=el('approvals');
    if(!panel)return;
    const endpoint='/admin/connections/approvals';
    try{
      const response=await operatorApi(endpoint);
      if(!response.ok)throw Error();
      const rows=await response.json();
      panel.replaceChildren();
      for(const row of rows){
        const item=document.createElement('section'),heading=document.createElement('h3'),details=document.createElement('pre');
        heading.textContent='External submission requested by '+row.requester+' · expires '+new Date(row.expires).toLocaleTimeString();
        details.style.cssText='white-space:pre-wrap;overflow-wrap:anywhere;user-select:text';
        details.textContent=row.details;
        item.append(heading,details);
        for(const action of ['deny','approve']){
          const btn=document.createElement('button');
          btn.type='button';btn.className='btn btn-sm';
          btn.textContent=action==='deny'?'Decline':'Approve exact submission';
          btn.onclick=async()=>{
            if(action==='approve'&&!confirm('Send these exact values to this website?\n\n'+row.details))return;
            item.inert=true;
            try{
              const result=await operatorApi(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},
                body:JSON.stringify({action,code:row.code,id:row.id})});
              if(!result.ok)throw Error();
              item.textContent=action==='approve'?'Queued for final checks.':'Submission declined.';
            }catch{item.textContent='Decision unavailable or already processed. Refresh to check.';}
          };
          item.append(btn);
        }
        panel.append(item);
      }
    }catch{panel.textContent='Could not refresh browser approvals.';}
  }
  async function call(body){
    const r=await operatorApi('/admin/connections',body?{method:'POST',timeoutMs:105000,
      headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{});
    if(r.status===423)throw Error('Walkthrough');
    if(!r.ok)throw Error('Unavailable');
    return r.json();
  }
  async function send(cmd,connect=false){
    if(busy)return;
    busy=true;
    close();
    el('refresh').disabled=true;list.inert=true;el('reserve').disabled=true;
    health();approvals();
    status.textContent=cmd?'Checking connection...':'Checking hosted browser...';
    try{
      let data=await call(cmd);
      if(connect)data=await call({action:'test',id:'teamwork'});
      render(data);
      if(cmd&&data.accounts.some(a=>a.state==='challenge'))edit('verify');
    }catch{
      try{
        render(await call());
        status.textContent='Could not complete that step. Check the status below. Wait 30 seconds before retrying sign-in.';
      }catch(error){
        status.textContent=error.message==='Walkthrough'?'Walkthrough in progress. Open Watch Nora to follow along.':'Hosted browser busy or offline. Refresh to retry.';
        list.replaceChildren();el('site').hidden=el('reserve').hidden=true;
      }
    }finally{busy=false;el('refresh').disabled=false;list.inert=false;el('reserve').disabled=false;}
  }
  form.onsubmit=async e=>{
    e.preventDefault();
    if(!mode||busy)return;
    const kind=mode,verify=kind==='verify',action=verify?'verify':'save';
    const payload=verify?{action,code:el('code').value}:{action,platform:kind,label:el('label').value,
      email:el('email').value.trim(),password:el('secret').value};
    if(kind==='site'){
      const lines=id=>el(id).value.split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
      Object.assign(payload,{pages:lines('pages'),actors:lines('actors'),login:el('login').value.trim(),submit:el('destination').value.trim()});
      if(!confirm('Authorize these Slack accounts to use the dedicated login on the listed pages?\n'+
        payload.actors.join(', ')+'\n'+payload.pages.join('\n')+'\nSign-in: '+(payload.login||'HTTP Basic')+
        '\n'+(payload.submit?'Reviewed form submissions to '+payload.submit:'Read only')))return;
    }
    close();
    try{
      const box=await seal(payload);
      await send({action,box,...verify&&{id:'teamwork'}},kind==='teamwork');
    }catch{status.textContent='Could not encrypt this login. Refresh and try again.';}
  };
  el('cancel').onclick=close;
  el('reserve').onclick=()=>edit('reserve');
  el('site').onclick=()=>edit('site');
  el('refresh').onclick=()=>send();
  // Reads do not take a browser lease. Stop polling and drop the image
  // when the tab is hidden, the operator session expires, or the dialog closes.
  const dialog=el('viewer'),image=el('frame'),dot=el('point');
  let revision='',seen=false;
  function clearImage(){
    revision='';
    image.hidden=dot.hidden=true;
    image.removeAttribute('src');
    el('empty').hidden=false;
  }
  function waiting(badge,heading,detail){
    clearImage();
    el('phase').textContent=badge;
    el('phase').dataset.live='false';
    el('wait').textContent=heading;
    el('detail').textContent=detail;
    el('step').textContent='Teamwork';
  }
  function display(data){
    if(data.phase==='offline')return waiting('Offline','Browser disconnected','Waiting for the hosted browser to reconnect.');
    if(data.phase==='idle')return waiting('Standby',seen?'Browser session ended':'Waiting for Nora',
      'Keep this window open. Approved screens will appear here when Nora makes a Teamwork walkthrough.');
    if(data.revision===revision)return;
    seen=true;
    const badge=data.phase==='working'?'Working':data.phase==='recording'?'Recording':'Rehearsing';
    if(!data.still)return waiting(badge,'Preparing the next screen','Only verified training views appear here.');
    revision=data.revision;
    el('phase').textContent=badge;el('phase').dataset.live='true';
    el('step').textContent=(data.step?'Step '+data.step:'Teamwork')+' · '+data.label;
    image.src='data:image/jpeg;base64,'+data.still;
    image.hidden=false;el('empty').hidden=true;
    dot.hidden=!data.point;
    if(data.point){
      dot.style.left=(data.point.x/1184*100)+'%';
      dot.style.top=(data.point.y/620*100)+'%';
    }
  }
  const poll=createCompletionAwarePoller({
    intervalMs:700,initialDelayMs:0,
    async work(signal){
      const r=await operatorApi('/admin/connections/watch?after='+encodeURIComponent(revision),
        {signal,cache:'no-store',timeoutMs:4500});
      if(signal.aborted||!dialog.open||document.hidden)return;
      if(r.status===401||r.status===403){
        waiting('Locked','Operator sign-in required','Refresh the dashboard to sign in again.');
        poll.stop();return;
      }
      if(!r.ok)throw Error('Preview unavailable');
      const data=await r.json();
      if(!signal.aborted&&dialog.open&&!document.hidden)display(data);
    },
    onError(){if(dialog.open)waiting('Reconnecting','Preview interrupted','Trying again automatically.');}
  });
  el('watch').onclick=()=>{
    close();seen=false;
    waiting('Connecting','Checking for a walkthrough','');
    dialog.showModal();poll.start();
  };
  el('close').onclick=()=>dialog.close();
  dialog.onclose=()=>{poll.stop();clearImage();};
  document.addEventListener('visibilitychange',()=>{
    if(!dialog.open)return;
    if(document.hidden){poll.stop();clearImage();}
    else poll.start();
  });
  window.addEventListener('pagehide',()=>{poll.stop();clearImage();dialog.close();});
  return ()=>send();
})();
