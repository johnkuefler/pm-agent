'use strict';

const loadConnections=(()=>{
  const el=id=>document.getElementById('nc-'+id);
  const form=el('form'),status=el('status'),list=el('list');
  const fields=['label','email','secret','code'];
  let ticket,mode,busy=false;
  const states={saved:'Sign-in needed',connected:'Training project verified',paused:'Paused',challenge:'Code required',
    expired:'Sign-in incomplete',unverified:'Check project access',unavailable:'Could not verify training project',reserved:'Stored only'};
  function close(){form.reset();form.hidden=true;mode=null;}
  function edit(kind){
    close();
    mode=kind;
    const verify=kind==='verify',team=kind==='teamwork';
    el('heading').textContent=verify?'Complete sign-in':team?'Connect Teamwork':'Store a login';
    el('help').textContent=verify?'Enter the current six-digit code. It is used once.':team?
      'Use the training account for limelightmarketing4.teamwork.com. Saving replaces the current login.':
      'Use a short label without private details. Nora cannot use this account until an approved integration is added.';
    el('email').type=team?'email':'text';
    el('user-label').textContent=team?'Training email':'Username';
    el('submit').textContent=verify?'Verify':team?'Save and test':'Store login';
    for(const name of fields){
      const show=verify?name==='code':name!=='code'&&(name!=='label'||!team);
      el(name).closest('label').hidden=!show;
      el(name).disabled=!show;
      el(name).required=show;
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
    el('reserve').hidden=false;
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
  async function call(body){
    const r=await operatorApi('/admin/connections',body?{method:'POST',timeoutMs:105000,
      headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{});
    if(!r.ok)throw Error('Unavailable');
    return r.json();
  }
  async function send(cmd,connect=false){
    if(busy)return;
    busy=true;
    close();
    el('refresh').disabled=true;list.inert=true;el('reserve').disabled=true;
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
      }catch{
        status.textContent='Hosted browser busy or offline. Refresh to retry.';
        list.replaceChildren();el('reserve').hidden=true;
      }
    }finally{busy=false;el('refresh').disabled=false;list.inert=false;el('reserve').disabled=false;}
  }
  form.onsubmit=async e=>{
    e.preventDefault();
    if(!mode||busy)return;
    const kind=mode,verify=kind==='verify',action=verify?'verify':'save';
    const payload=verify?{action,code:el('code').value}:{action,platform:kind,label:el('label').value,
      email:el('email').value.trim(),password:el('secret').value};
    close();
    try{
      const box=await seal(payload);
      await send({action,box,...verify&&{id:'teamwork'}},kind==='teamwork');
    }catch{status.textContent='Could not encrypt this login. Refresh and try again.';}
  };
  el('cancel').onclick=close;
  el('reserve').onclick=()=>edit('reserve');
  el('refresh').onclick=()=>send();
  return ()=>send();
})();
