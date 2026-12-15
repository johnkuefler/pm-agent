'use strict';

function pmPage(state){
  const esc=v=>escHtml(String(v));
  const when=t=>t?new Date(t).toLocaleString():'Pending';
  return state.projects.map((r,i)=>{
    const controls=(label,action)=>'<button class="btn btn-sm" data-index="'+i+'" data-pm="'+action+'">'+label+'</button>';
    const n=r.counts,m=r.metrics;
    return '<section class="section"><h2>Project '+esc(r.project)+' / '+esc(r.mode)+'</h2>'+
      '<p>'+esc([r.paused?'Paused':r.busy?'Review in progress':r.owner?'Owned by Nora':'Awaiting ownership',
        r.issue,r.health,r.channel&&'#'+r.channel,...(r.gaps||[]).map(g=>g+' unavailable')].filter(Boolean).join(' | '))+'</p>'+
      (n?'<p>Shared tasks only. '+esc(n.open)+' open, '+esc(n.late)+' past due, '+esc(n.dueToday)+' due today, '+esc(n.unassigned)+' unassigned.</p>':'')+
      (m?'<p>'+esc(m.closed)+' closures observed, '+esc(m.reopened)+' reopened. '+esc(m.previouslyFlagged)+' closures had a prior risk flag.</p>':'')+
      (r.driving?'<p>Delivery planning enabled. Last plan '+esc(when(r.deliveryChecked))+'.</p>':'')+
      (r.githubChecked?'<p>GitHub activity observed '+esc(when(r.githubChecked))+'.</p>':'')+
      '<p>Last review '+esc(when(r.checked))+'. '+esc(r.pending)+' pending decisions. Ask Nora how the project is going in your Slack DM.</p>'+
      '<p>'+r.recent.map(v=>esc(when(v.at)+' '+v.kind+' '+v.status)).join('<br>')+'</p>'+
      (r.paused?(r.issue==='unconfirmed'?'Reconcile the unconfirmed action before reconfiguring.':controls('Resume','resume')):
        controls('Review now','review')+' '+controls('Pause','pause'))+'</section>';
  }).join('')||'<section class="section">No projects enrolled.</section>';
}
async function loadPM(change){
  const body=document.getElementById('pm-body'),status=document.getElementById('pm-status');
  status.textContent='Checking project ownership...';
  try{
    const apiPath='/admin/brain/pm';
    if(change){
      const res=await operatorApi(apiPath,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(change)});
      if(!res.ok)throw Error('Could not change this project. Refresh to check the current state.');
    }
    const res=await operatorApi(apiPath);
    if(!res.ok)throw Error('Sign in as a dashboard operator to review projects.');
    const state=await res.json();
    body.innerHTML=pmPage(state);
    status.textContent=state.unmanaged?.length?'Owned projects awaiting enrollment: '+state.unmanaged.join(', '):
      'Private details are available only in the verified sponsor DM.';
    body.onclick=e=>{
      const b=e.target.closest('button[data-pm]');
      if(!b)return;
      const {project,version}=state.projects[Number(b.dataset.index)];
      if(b.dataset.pm==='resume'&&!window.confirm('Resume delegated PM work on '+project+'?'))return;
      loadPM({action:b.dataset.pm,project,version});
    };
  }catch(e){status.textContent=e.message;}
}
