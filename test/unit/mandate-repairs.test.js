'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {knowledgeService} = require('../../src/runtime/knowledge-service');
const {agencyBriefs} = require('../../src/runtime/brain/agency-brief');
const {agencyCalendar, localDateAnswer} = require('../../src/lib/scheduling');
const {asksDiscussion} = require('../../src/surfaces/meeting/discussion-answer');
const {validateNotes} = require('../../src/surfaces/meeting/assistance-model');
const {isCalendarEdit} = require('../../src/surfaces/slack/conversation-policy');
const {targetTaskName} = require('../../src/runtime/brain/agency-brief');

test('Last Call in a named deliverable resolves to the task title',()=>{
  const client={name:'Sample Client'};
  assert.equal(targetTaskName('What’s the status of the Sample Client Last Call Late Season Sale Email, and who owns it?',client),'last call late season sale email');
  assert.equal(targetTaskName('What is the status of our last meeting?',client),'');
});

test('a status meeting move selects the calendar even after a task turn',()=>{
  assert.equal(isCalendarEdit('Can you move our Sample Client status meeting to Thursday?'),true);
  assert.equal(isCalendarEdit('Move the task for the status meeting to Thursday.'),false);
  assert.equal(isCalendarEdit('What changed in the status meeting?'),false);
});

test('shared Slack and Zoom source reads and an old client brief exclude restricted rows before synthesis',async()=>{
  const common={projectId:41,isPrivate:false};
  const lists={1:common,2:{...common,isPrivate:true},3:{...common,lockdownId:4},4:{projectId:41},5:{...common,projectId:88}};
  const rows=[common,{...common,isPrivate:true},{...common,lockdown:true},{projectId:41},{...common,projectId:88}];
  const tasks=[...rows.map((r,i)=>({...r,name:'task'+i,tasklistId:1})),...Object.keys(lists).slice(1).map(id=>({...common,name:'list'+id,tasklistId:id}))];
  const twGet=async url=>url.includes('tasks.json')?{tasks,included:{tasklists:lists}}:url.includes('milestones')?{milestones:rows.map((r,i)=>({...r,name:'milestone'+i}))}:{project:{id:41,name:'Fixture'}};
  const scope=()=>({revision:'fixture',resources:['p'],catalog:{p:{type:'teamwork',projectId:'41',title:'Fixture',link:'https://example.org/project'}}});
  const source=knowledgeService({twGet,financial:()=>false});
  const records=JSON.parse((await source(scope,{resource:'p',documentId:'record'})).content);
  assert.deepEqual(records.tasks.map(r=>r.title),['task0']);
  assert.deepEqual(records.milestones.map(r=>r.title),['milestone0']);
  const previous=process.env.TEAMWORK_BASE_URL;
  process.env.TEAMWORK_BASE_URL='https://example.org';
  try {
    const briefs=agencyBriefs({twGet,financial:()=>false});
    const [section]=await briefs.currentSections([{type:'teamwork',key:'41',text:'private stale payload'}],{projects:[{id:'41',name:'Fixture'}]});
    assert.equal(section.text,'task0');
  } finally {if(previous)process.env.TEAMWORK_BASE_URL=previous;else delete process.env.TEAMWORK_BASE_URL;}
});

test('agency date and Monday to Sunday window use the local calendar through midnight and DST',()=>{
  for(const [instant,today,monday,sunday] of [
    ['2026-12-09T05:31Z','2026-12-08','2026-12-07','2026-12-13'],
    ['2026-12-09T06:00Z','2026-12-09','2026-12-07','2026-12-13'],
    ['2026-03-08T08:01Z','2026-03-08','2026-03-02','2026-03-08'],
    ['2026-11-01T07:01Z','2026-11-01','2026-10-26','2026-11-01']]){
    assert.deepEqual(agencyCalendar(new Date(instant)),{today,monday,sunday});
  }
  assert.match(localDateAnswer('What date is today for us in Kansas City?',new Date('2026-12-09T05:31Z')),/Tuesday, December 8/);
  assert.equal(localDateAnswer('What is the date in Tokyo?'),null);
});

test('current-call followups stay with the call and promises retain speaker attribution',()=>{
  assert.equal(asksDiscussion('What did we agree on while you were muted?'),true);
  assert.equal(asksDiscussion('And did we actually approve Friday?',true),true);
  assert.equal(asksDiscussion('What did we agree in the previous meeting?',true),false);
  const transcript=[{speaker:'Taylor',text:'I will send the mockup on Thursday.'},{speaker:'Morgan',text:'Friday might work. Nobody has approved it yet.'}];
  const todo={text:'Send the mockup',source_index:0,quote:transcript[0].text};
  const result=validateNotes({summary:'Review',todos:[todo,todo],decisions:[{text:'Friday approved',quote:transcript[1].text,source_index:1}]},transcript);
  assert.equal(result.todos.length,1);assert.equal(result.todos[0].owner,'Taylor');assert.deepEqual(result.decisions,[]);
});

test('read-only calendar fallback only gives the requester dates and titles of their own events',async()=>{
  const {createGoogleCalendarTools}=require('../../src/integrations/google-calendar-tools');
  const attendeeHash=require('node:crypto').createHash('sha256').update('verified@example.com').digest('hex');
  let path;
  const http={request:async args=>{path=args.url;return {data:{items:[
    {summary:'private to somebody else',attendees:[{email:'other@example.com'}]},
    {summary:'shared event',description:'private notes',attendees:[{email:'Verified@example.com'}]}
  ]}}}};
  const reader=createGoogleCalendarTools({getAccessToken:async()=>'fixture',http,attendeeHash})
    .find(tool=>tool.definition.name==='calendar_list_events');
  const result=await reader.execute({calendar_id:'unrelated'});
  assert.match(path,/calendars\/primary\/events$/);
  assert.deepEqual(result.events.map(e=>e.summary),['shared event']);
  assert.doesNotMatch(JSON.stringify(result),/private|other@example/);
});
