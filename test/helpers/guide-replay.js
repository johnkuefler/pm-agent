'use strict';

const {createHmac}=require('node:crypto');
const {verifySlackRequest}=require('../../src/runtime/source-attestation');
const {keyFor}=require('../../src/runtime/collaboration-store');
const {staffGuide,guideKey,selectSections}=require('../../src/surfaces/slack/staff-guide');
const {interactionQuality}=require('../../src/runtime/interaction-quality');
const {evaluate}=require('../../src/runtime/interaction-evaluation');
const scenarios=require('../fixtures/staff-questions');
const {sourceRegion}=require('./server-source');
const financial=require('node:vm').runInNewContext(
  sourceRegion('const FINANCIAL_PATTERNS =','function addTask(')+'\ncontainsFinancialContent',
  require('../../src/lib/financial-estimates'));

function memory(){
  const data=new Map();
  return {read:async k=>data.get(k),update:async(k,f)=>{
    const v=f(data.get(k));
    if(v)data.set(k,{...v,version:(data.get(k)?.version||0)+1});
    return {changed:!!v,value:data.get(k)};
  }};
}

async function replay(guide,team,{select=selectSections,at=guide.startsAt+60000,staff=true,social}={}){
  const store=memory(),rows=[],cases=scenarios(team),results=[];
  const quality=interactionQuality({store,financial,now:()=>at});
  await store.update(guideKey('T'),()=>({...guide}));
  let index=0;
  async function worker(){
    while(index<cases.length){
      const i=index++,{q,want,prior}=cases[i],user='U'+i,channel='D'+i;
      if(prior.length)await store.update(keyFor('workflow',['T',channel,user]),()=>({
        eventTime:at/1000-1,expires:at+10000,guideVersion:1,sections:prior,thread:null
      }));
      const timestamp=String(at/1000);
      const body={team_id:'T',event_id:'E'+i,event:{type:'message',channel_type:'im',channel,user,ts:timestamp,text:q}};
      const rawBody=JSON.stringify(body);
      const signature='v0='+createHmac('sha256','test').update('v0:'+timestamp+':'+rawBody).digest('hex');
      const {attestation}=verifySlackRequest({body,rawBody,timestamp,signature,signingSecret:'test',now:new Date(at)});
      let called=false,got=[],error=false,lead=0;
      const start=Date.now();
      const {interpret,turn}=require('../../src/surfaces/slack/turn');
      if(social)await interpret(body.event,attestation,social,{},prior.map(n=>({role:'assistant',content:guide.sections[n-1].text})));
      const handle=staffGuide({store,access:{staff:async()=>staff,guideMember:async()=>staff},policy:()=>({workspace:'T'}),financial,
        serialize:(_,f)=>f(),now:()=>at,select:async input=>{
          called=true;
          try{return await select(input);}catch(e){error=true;throw e;}
        },post:async(origin,msg,obs)=>{
          lead=(guide.leads||[]).findIndex(line=>msg.startsWith(line.replaceAll('&','&amp;')+' '))+1;
          if(lead)msg=msg.slice(guide.leads[lead-1].replaceAll('&','&amp;').length+1);
          const ids=guide.sections.flatMap(({text},j)=>msg.includes(text.replaceAll('&','&amp;'))?[j+1]:[]);
          const exact=ids.sort((a,b)=>msg.indexOf(guide.sections[a-1].text.replaceAll('&','&amp;'))-
            msg.indexOf(guide.sections[b-1].text.replaceAll('&','&amp;')))
            .map(n=>guide.sections[n-1].text.replaceAll('&','&amp;')).join('\n\n');
          got=obs.guideGap && msg && !ids.length?'gap':ids.length && msg===exact?ids.sort((a,b)=>a-b):['unexpected'];
          rows.push({response_kind:'scoped_reply',handling_status:'delivered',received_at:at,responded_at:at+Date.now()-start,
            metadata:{quality:quality.scoped(origin,msg,true,obs)}});
          return {ok:true,ts:timestamp};
        }});
      await handle(body,attestation);
      const ok=!error && JSON.stringify(got)===JSON.stringify(want);
      results[i]={id:i+1,q,prior,want,got,lead,called,error,ok,route:turn(body.event)?.route,ms:Date.now()-start};
    }
  }
  await Promise.all(Array.from({length:6},worker));
  const {daily}=await evaluate(store,rows,[],[],[],at+3600000);
  const times=results.filter(r=>r.called).map(r=>r.ms).sort((a,b)=>a-b);
  return {summary:{total:results.length,passed:results.filter(r=>r.ok).length,calls:times.length,
    p50:times[Math.floor(times.length*.5)],p95:times[Math.floor(times.length*.95)],daily},results};
}

const indirectFollowups=[
  'what should I bring?',
  'do I also need estimates when I move my work?',
  'does that include stuff I already finished?',
  'how do you want me to group everything?',
  'anything I need to have ready beforehand?',
  'so just the open ones then?'
];
module.exports={replay,memory,financial,indirectFollowups};
if(require.main===module){
  const fs=require('node:fs');
  const [file,team,out]=process.argv.slice(2);
  if(!file||!team||!out||!process.env.OPENAI_API_KEY)throw Error('Supply a guide file, team alias, report path and model access');
  process.env.NORA_KNOWLEDGE_ENABLED='1';
  replay(JSON.parse(fs.readFileSync(file,'utf8')),team).then(report=>{
    fs.writeFileSync(out,JSON.stringify(report,null,2));
    console.log(report.summary);
    if(report.results.some(r=>!r.ok))process.exitCode=1;
  });
}
