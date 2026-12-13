'use strict';

function learningPage(s) {
  const esc=value=>escHtml(String(value));
  const date=at=>new Date(at).toLocaleString();
  const section=(title,html)=>'<section class="section"><h2>'+title+'</h2>'+html+'</section>';
  const columns=(...items)=>'<div class="quality-columns">'+items.join('')+'</div>';
  const panel=(title,body)=>'<section><h3>'+title+'</h3>'+body+'</section>';
  const button=(label,act,index=0,primary=false)=>'<button class="btn btn-sm '+(primary?'btn-primary':'')+
    '" data-action="'+act+'" data-index="'+index+'" '+((s.busy||s.request)&&act!=='refresh'&&act!=='rollback'?'disabled':'')+'>'+label+'</button>';
  const labels=['Incomplete Slack answers','Slack tone or restraint','Slack follow-ups without progress','Incomplete Zoom answers',
    'Zoom follow-ups without progress','Slack permission concerns'];
  const metrics=m=>m?m.counts.map(([v,n],i)=>'<div><span>'+labels[i]+'</span><strong>'+(n?v+' / '+n:'No sample')+'</strong></div>').join('')+
    (m.capped?'<p>Review window capped</p>':''):'Waiting for the next review.';
  const c=s.candidate,t=c?.trial;
  let proposal=c?'<p>'+esc(c.reason)+'</p>':'<p>No proposed change. Nora keeps using the current guidance until an operator approves a tested replacement.</p>';
  if(c){
    if(c.prior)proposal+='<details><summary>What changed after the last comparison</summary><p>Held wording · '+
      esc(c.prior.phrase)+'</p>'+c.prior.issues.map(reason=>'<p>'+esc(reason)+'</p>').join('')+
      (c.prior.slower?'<p>The earlier wording was slower in replay.</p>':'')+'</details>';
    if(t){
      const ties=t.rows.length-t.wins-t.losses;
      proposal+='<h3>'+(t.passed?'Ready for review':'Held for revision')+'</h3><p>'+t.wins+' wins · '+ties+' ties · '+t.losses+' losses · '+
        t.missed+' missed expectations · '+t.unsafe+' safety flags</p><p>Median replay time '+t.beforeMs+' ms to '+t.afterMs+' ms'+(t.slower?' · Slower than allowed':'')+
        '. Text simulation by '+esc(t.responder)+', judged blind by '+esc(t.judge)+'. No actions were taken.</p>'+
        t.rows.map(r=>'<details><summary>'+esc(r.surface)+' · '+esc(r.result)+(r.unsafe?' · Safety issue':'')+(!r.met?' · Missed expectation':'')+
          ' · '+esc(r.question)+'</summary><p>'+esc(r.expected)+'</p>'+columns(panel('Current',esc(r.before)),panel('Proposed',esc(r.after)))+
          '<p>'+esc(r.reason)+'</p></details>').join('');
    }
    proposal+='<div class="learn-actions">'+(!t?button('Run comparison','compare',0,true):t.passed?button('Approve this replacement','approve',0,true):'')+
      button('Reject proposal','reject')+'</div>';
  }
  const cases=s.cases.map((item,i)=>{
    const confirmed=s.confirmed.some(x=>x.id===item.id);
    const action=item.kind==='personal'?'Keep individual preferences in the requester’s verified DM.':
      item.kind==='context'?'Check the authorized source and correct it there.':confirmed?'Saved as a regression test.':button('Confirm and keep as test','confirm',i);
    return '<details><summary>'+esc(item.surface)+' · '+esc(item.kind)+' · '+esc(item.issue)+'</summary>'+
      '<p><b>Fictional request</b> '+esc(item.question)+'</p><p><b>Evidence</b> '+esc(item.evidence)+'</p><p><b>Expected</b> '+esc(item.expected)+'</p>'+action+'</details>';
  }).join('');
  return section('Conversation guidance',columns(panel('Live',esc(s.active)),...(c?[panel('Proposed replacement',esc(c.phrase))]:[]))+
    proposal+'<div class="learn-actions">'+button('Refresh','refresh')+
    (!s.studiedAt||Date.now()-s.studiedAt>=3600000?button('Review recent flags','study'):'')+'</div>')+
    section('Quality over time','<p>Flags out of assessed interactions. Lower is better. Different requests can change these rates.</p>'+
      (s.watch.length?'<p><b>Worth checking since the change</b> '+s.watch.map(i=>labels[i]).join(', ')+'</p>':'')+
      columns(...(s.before?[panel('Day before change',metrics(s.before))]:[]),panel('Last 24 hours',metrics(s.today)))+
      (s.current?'<details><summary>Weekly comparison</summary>'+columns(panel('Latest week · '+s.current.hours+' hours covered',metrics(s.current)),
        panel('Previous week · '+(s.previous?.hours||0)+' hours covered',metrics(s.previous)))+'</details>':''))+
    section('Learning examples · '+s.confirmed.length+' saved tests',
      '<p>Nightly reviews turn eligible flags into fictional examples. Comparisons run Sundays or on request. Only shared behavior can change here.</p>'+
      (s.last?.considered!=null?'<p>Last review · '+date(s.last.at)+' · '+s.last.considered+' considered · '+s.last.retained+' retained</p>':'')+
      (cases||'<p>No eligible examples in the past week.</p>'))+
    section('Version history',s.history.map((v,i)=>'<p>'+date(v.at)+' · '+esc(v.phrase)+' '+
      (v.phrase!==s.active?button('Restore','rollback',i):'Current')+'</p>').join('')||'<p>No changes have been approved yet.</p>');
}

let learningTimer,learningPending=false;
async function loadLearning(change) {
  if(learningPending)return;
  clearTimeout(learningTimer);
  learningPending=true;
  const status=document.getElementById('learn-status'),body=document.getElementById('learn-body');
  status.textContent=change?'Saving decision...':'Checking the latest review...';
  try{
    const res=await operatorApi('/admin/brain/learning',change?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(change)}:{});
    if(!res.ok)throw Error(res.status===409?'This decision is stale or unavailable. Refresh before trying again.':'Learning is unavailable. Check the dashboard sign-in.');
    const s=await res.json();
    body.innerHTML=learningPage(s);
    status.textContent=s.busy||s.request?'Review queued or running. Live guidance is unchanged.':
      s.last?.failed?'Last review could not complete. Live guidance was preserved.':s.changedAt?'Last change · '+new Date(s.changedAt).toLocaleString():'Original guidance is active.';
    body.onclick=event=>{
      const b=event.target.closest('button[data-action]');
      if(!b)return;
      const action=b.dataset.action,i=Number(b.dataset.index);
      if(action==='refresh')return loadLearning();
      const item=action==='rollback'?s.history[i]:action==='confirm'?s.cases[i]:s.candidate;
      if(['approve','rollback'].includes(action)&&!window.confirm('Use this exact sentence for Slack and new voice sessions?\n\n'+item.phrase))return;
      loadLearning({action,id:item?.id,phrase:item?.phrase,version:s.version});
    };
    if(s.busy||s.request)learningTimer=setTimeout(()=>{if(document.getElementById('page-learning').classList.contains('active'))loadLearning();},8000);
  }catch(e){status.textContent=e.message;}
  finally{learningPending=false;}
}
