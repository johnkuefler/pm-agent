'use strict';

// Restore the native layout only when every visible example can be tied
// to this recording. Ordinary account screens keep their stricter mask.
const duration=n=>[Math.floor(n/60)?Math.floor(n/60)+'h':'',n%60?n%60+'m':''].filter(Boolean).join(' ');
async function demoScreen(page,demo,clip,menu){
  const data={rows:demo.plan.map(([project,task,...minutes])=>({project,task,cells:minutes.map(duration)})),
    total:duration(demo.total),menu,values:[...demo.totals,demo.total,...demo.plan.flatMap(r=>[...r.slice(2),r.slice(2).reduce((a,b)=>a+b,0)])].map(duration)};
  const shield=await page.addStyleTag({content:[
    'body * {visibility:hidden !important;transition:none !important;animation:none !important;background-image:none !important}',
    'body main, body main *, body [role=menuitem],body [role=menuitem] *,body [role=option],body [role=option] * {visibility:visible !important}',
    'body :is(img,image,iframe,canvas,video,embed,object,textarea,select,svg text,foreignObject,input),body [data-nora-masked],body [data-nora-masked] * {visibility:hidden !important}',
    'body [role=menuitem],body [role=option]{background:white !important}',
    'body main [data-identifier=user-timesheet-row-day-input] > div {opacity:1 !important}',
    'body main [data-identifier=user-timesheet-row-day-input] input {visibility:visible !important;color:#15213d !important;-webkit-text-fill-color:#15213d !important;opacity:1 !important;font-weight:600 !important}',
    'body *::before,body *::after{content:none !important}'
  ].join('\n')});
  const check=async init=>page.evaluate(({rows,total,values,init})=>{
    const main=document.querySelector('main');
    const view=main.querySelector('[data-identifier=user-timesheet-view-switch-button]')?.innerText.trim();
    const field='[data-identifier=user-timesheet-row-day-input] input';
    if(view==='Sheet'){
      const native=[...main.querySelectorAll('tr')].filter(r=>r.querySelector(field));
      if(native.length!==rows.length||!main.innerText.includes(total))return;
      for(const {project,cells} of rows){
        const row=native.find(r=>r.innerText.split('\n').includes(project));
        if(!row||JSON.stringify([...row.querySelectorAll(field)].map(i=>i.value))!==JSON.stringify(cells))return;
      }
    }else if(view!=='Calendar'||!rows.every(r=>main.innerText.includes(r.task)))return;
    const labels=new Set(['Example studio',...values,...rows.flatMap(r=>[r.task,r.project])]);
    const generic=/^(?:Home|Time|Timesheet|My timesheet|Company timesheet|All time|Approvals|This week|Today|Week|Month|Day|Calendar|Sheet|Log time|Filter|Filters|Search|View tasks|Sort|Day total|Week total|Projects \/ Tasks|Copy last week|Add project or task|Submit for approval|[SMTWF]|Mon|Tue|Wed|Thu|Fri|Sat|Sun|[0-3]?\d|\d{1,2}(:\d{2})? ?[AP]M|[0-2]?\d:\d{2}|(?:Timesheet unsubmitted for )?[A-Za-z]{3} \d{1,2} [\u2013-] (?:[A-Za-z]{3} )?\d{1,2}, \d{4})$/i;
    const walker=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);
    while(walker.nextNode()){
      const node=walker.currentNode,el=node.parentElement,text=node.nodeValue.trim();
      if(!text||!el?.checkVisibility({visibilityProperty:true}))continue;
      if(labels.has(text)||generic.test(text)||/^\d\d:\d\d - \d\d:\d\d$/.test(text)||/^(?:Timed|Week total:|Billable time:|Non-billable time:|0h)$/.test(text))continue;
      if(!init)return;
      el.setAttribute('data-nora-masked','');
    }
    if([...document.querySelectorAll('input')].some(e=>e.checkVisibility({visibilityProperty:true})&&
      (!e.matches(field)||!values.includes(e.value))))return;
    return view;
  },{...data,init});
  try{
    const view=await check(true);
    if(!view||await check(false)!==view)throw Error('Unverified sample records');
    const frame=await page.screenshot({type:'jpeg',quality:94,clip,caret:'hide'});
    if(frame.length>290000||await check(false)!==view)throw Error('Demo changed');
    return {frame:frame.toString('base64'),view};
  }finally{
    await shield.evaluate(e=>{e.remove();document.querySelectorAll('[data-nora-masked]').forEach(el=>el.removeAttribute('data-nora-masked'));});
    await page.waitForTimeout(350);
  }
}
module.exports={demoScreen,duration};
