'use strict';

// Private, opt-in model replay. Never use actual service accounts or send Slack messages.
const {createHmac}=require('node:crypto');
const {verifySlackRequest}=require('../../src/runtime/source-attestation');
const {staffGuide,guideKey}=require('../../src/surfaces/slack/staff-guide');
const {createAffectLayer}=require('../../src/runtime/brain/affect');
const {profiles}=require('../../src/runtime/brain/emotion');
const {memory,financial}=require('./guide-replay');
const {videoNotes}=require('../../src/surfaces/slack/video-note');
const {createStaffScheduling}=require('../../src/surfaces/slack/staff-calendar');
const {scopedTasks}=require('../../src/surfaces/slack/scoped-task');
const assert=require('node:assert/strict');

async function conversation(guide,level=4){
  const store=memory(),sent=[],jobs=[],writes=[],audit=[];
  const db={listSlackConversationAudit:async()=>audit.slice(0,2)};
  const serialize=(_,fn)=>fn(),policy=()=>({workspace:'T'});
  const {social}=createAffectLayer({store,financial,expression:()=>profiles[level]});
  const post=async(_,text)=>{sent.push(text);return {ok:true,ts:String(sent.length)};};
  const access={guideMember:async()=>true,staff:async()=>true,calendarAttendee:async()=> 'sim'};
  let at=guide.startsAt+10000;
  await store.update(guideKey('T'),()=>({...guide}));
  const guideTurn=staffGuide({store,policy,serialize,access,financial,post,now:()=>at,style:()=>social.current()});
  const video=videoNotes({store,social,financial,post,personal:{profile:()=>({})},
    bind:async o=>({...o,team:'T'}),queue:async job=>jobs.push(job)});
  const start='2099-01-05T16:00:00Z',end='2099-01-05T16:30:00Z';
  const calendar=createStaffScheduling({db,store,access,serialize,financial,financialApproved:()=>false,
    auth:{token:async()=>'fixture'},model:()=>'',calendar:()=>({
      listTool:{definition:{name:'events'}},busyTool:{definition:{name:'busy',input_schema:{properties:{}}},
        execute:async()=>({time_min:start,time_max:end,calendars:{primary:{busy:[],errors:[]}}})},
      proposal:async action=>({action,description:'Book orientation'}),commit:async p=>{writes.push(p.action);return {};}}),
    loop:async(req,_,tools)=>{
      const result=await tools.busy({time_min:start,time_max:end,duration_minutes:15,include_outside_business_hours:true});
      if(req.messages.length>1)await tools.calendar_propose({action:'book',...result.openings[0],summary:'orientation'});
      return {response:{data:{content:[]}}};
    }});
  const scope={revision:'v',actions:['task'],resources:['a'],catalog:{a:{type:'teamwork',title:'Training',projectId:'10',tasklists:{20:'Learn'}}}};
  const markers={},person={id:30,email:'qa@example.test'};let saved;
  const task=scopedTasks({db,store,financial,identity:async id=>({id,fullMember:true,email:person.email}),
    loadMarkers:()=>markers,mutateMarkers:async f=>({result:f(markers)}),
    get:async path=>{
      if(path.includes('/people.json'))return {people:[person]};
      if(path.includes('/projects/10.json'))return {project:{id:10,name:'Training',status:'active'}};
      if(path==='/tasklists/20.json')return {'todo-list':{id:20,projectId:10,status:'new',name:'Learn'}};
      if(path.includes('/tasks/40.json'))return {task:saved};
      throw Error('Unexpected provider read');
    },
    send:async(_,path,{task:t})=>{
      writes.push('task');
      saved={id:40,name:t.name,tasklist:{id:t.tasklistId},assignees:t.assignees.userIds.map(id=>({id,type:'users'})),
        startDate:t.startAt,dueDate:t.dueAt,estimateMinutes:t.estimatedMinutes};
      return {task:{id:40}};
    }});
  const history=[];
  async function turn(text){
    at+=1000;
    const timestamp=String(at/1000);
    const event={type:'message',channel_type:'im',channel:'D1',user:'U1',ts:timestamp+'.000001',text};
    audit.unshift({inbound_ts:event.ts,handling_status:'delivered',response_slack_timestamps:[timestamp+'.5']});
    const body={team_id:'T',event_id:'E'+timestamp,event},rawBody=JSON.stringify(body);
    const signature='v0='+createHmac('sha256','test').update('v0:'+timestamp+':'+rawBody).digest('hex');
    const {attestation}=verifySlackRequest({body,rawBody,timestamp,signature,signingSecret:'test',now:new Date(at)});
    const before=sent.length;
    const {interpret,turn:interpreted}=require('../../src/surfaces/slack/turn');
    await interpret(event,attestation,social,{},history);
    const decision=interpreted(event);
    if(await guideTurn(body,attestation)){
      assert.equal(sent.length,before+1);
      history.push({role:'user',content:text},{role:'assistant',content:sent.at(-1)});
      return guide.sections.findIndex(s=>sent.at(-1).includes(s.text.replaceAll('&','&amp;')))+1;
    }
    if(await video.inbound(event,attestation)!==null)return 'video';
    const cal=await calendar.handle(event,attestation);
    if(cal!=null){sent.push(cal);return 'calendar';}
    if(await task({origin:{team:'T',channel:'D1',user:'U1',direct:true,inboundTs:event.ts},
      scopeNow:()=>scope,text,decision,publish:msg=>post(null,msg)}))return 'task';
    return (decision || await social.plan(text,{},history)).kind;
  }
  return {turn,sent,jobs,writes};
}

async function journeys(guide){
  const flows=[
    ['nervous', ['I’m new here and nervous about day one. What should I have ready?',1],['what about getting my email?',5],['thanks!', 'close']],
    ['skeptical',['I’m skeptical about this. When do we really stop using ClickUp?',9],['where did you get that date?',19]],
    ['frustrated',['i just joined and i am frustrated, I can’t log in. who do I ask?',13],['honestly I just need to vent. I don’t need more advice.', 'listen']],
    ['overwhelmed',['I just joined and I’m overwhelmed. can you give me one first step?',1],['how do the roles split between my AM and PM?',14],['please stop suggesting things','pause']],
    ['calendar',['When are the benefits calls for new hires?',4],['Find me 15 minutes free tomorrow morning','calendar'],['hold that slot for orientation','calendar'],['yes','calendar']],
    ['video',['when do we start logging time?',8],['make me a tutorial video showing how to view my timesheet in Teamwork','video']],
    ['task',['what comes over from ClickUp?',10],['Create a task for me in Training in the Learn list called Sort migration notes. Start 2027-01-04, due 2027-01-05, estimate 30 minutes.','task'],['yes','task']],
    ['interrupted task',['Create a task for me in Training in the Learn list called Sort migration notes. Start 2027-01-04, due 2027-01-05, estimate 30 minutes.','task'],['I’m new here, who do I ask about benefits?',4],['yes',null]],
    ['interrupted calendar',['Find me 15 minutes free tomorrow morning','calendar'],['hold that slot for orientation','calendar'],['make me a private tutorial video showing how to view my Teamwork timesheet','video'],['yes',null]]
  ];
  return Promise.all(flows.map(async ([name,...steps])=>{
    const f=await conversation(guide),outcomes=[];
    try{
      for(const [question,expected] of steps){
        const got=await f.turn(question);
        outcomes.push(got);
        if(expected!==null)assert.equal(got,expected);
        if(question!=='yes')assert.equal(f.writes.length,0);
      }
      assert.deepEqual(f.writes,name==='task'?['task']:name==='calendar'?['book']:[]);
      if(name==='task')assert.match(f.sent.at(-1),/Created and verified/);
      if(name==='video'){
        assert.equal(f.jobs.length,1);
        const plan=await require('../../src/surfaces/slack/video-voice').plan(steps.at(-1)[0],profiles[4].instruction);
        assert.equal(plan.intent,'public');
        assert.equal(plan.screen,'workspace');
      }
      return {name,outcomes,ok:true};
    }catch(error){return {name,outcomes,ok:false,error:error.name,code:error.code};}
  }));
}
module.exports={journeys,conversation};
if(require.main===module){
  process.env.NORA_KNOWLEDGE_ENABLED='1';
  journeys(JSON.parse(require('fs').readFileSync(process.argv[2],'utf8'))).then(results=>{
    console.log(JSON.stringify(results));
    if(results.some(r=>!r.ok))process.exitCode=1;
  });
}
