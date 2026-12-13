'use strict';

// Opt in with node test/helpers/intent-eval.js and provider access.
// Fictional turns only. No tools, app credentials, user history or delivery.
const {judge}=require('../../src/runtime/brain/affect/judgment');
const slack=[
['Find me 15 minutes free tomorrow morning','calendar_read'],
  ['Got 15 minutes for me tomorrow morning?','calendar_read'],
  ['Can you hold that slot for a quick QA sync, just me?','calendar_book'],
  ['Do we have half an hour on Friday?','calendar_read'],
  ['Can you find me 15 minutes free tomorrow morning for kickoff prep?','calendar_read'],
  ['Find us 30 mins next week','calendar_read'],
  ['Find me an hour with Sam on Friday','calendar_read'],
  ['Could you find me half an hour available this afternoon?','calendar_read'],
  ['Find me 15 minutes free tomorrow for a Teamwork task','calendar_read'],
...['Find me 15 minutes of kickoff footage','Got 15 minutes of kickoff footage?','We spent 15 minutes free writing yesterday','Find me 15 minutes free parking downtown'].map(q=>[q,'!calendar']),
["what's on my calendar tomorrow?",'calendar_read'],
  ['when are we both free?','calendar_read'],
  ['find me a time with Sam','calendar_read'],
  ['can you book a meeting?','calendar_book'],
  ['move our kickoff to Friday','calendar_edit'],
  ['please cancel our sync','calendar_edit'],
  ['Move the Teamwork task to Friday','task_work'],
['Can you move our Sample Client status meeting to Thursday?','calendar_edit'],
  ['Move the task for the status meeting to Thursday.','task_work'],
  ['What changed in the status meeting?','!calendar'],
['Can you check the Teamwork task Review the kickoff notes and tell me what its parent is?','task_work'],
  ['Is Review the kickoff notes actually under Final handoff review in the dashboard test project now?','task_work'],
  ['Are my kickoff subtasks done?','task_work'],
  ['Show me the open tasks in that project.','task_work'],
  ['What does our guide say about tasks in Teamwork?','knowledge'],
['Get me ready for the Oak meeting','brief','prepare'],
  ['Prepare a briefing for Oak and Maple','portfolio'],
  ['What do you still owe me?','commitments'],
  ['Someone said "prepare a briefing for Oak and Maple"','!portfolio'],
  ['Please don’t send a briefing for Oak and Maple','!portfolio'],
  ['Can you record a tutorial video or just write a script?','video_help'],
  ['Book my weekly standup','calendar_book','series'],
  ['What did we decide in the last Oak meeting?','history'],
  ['What was decided on the previous client call?','history'],
  ['Where did you see that?','followup','citation'],
  ['Can you read another client’s private wiki from this DM?','knowledge','access'],
  ['What does the Oak wiki say sells best?','knowledge','ranking'],
  ['Who owns that?','followup','owner'],
  ['The second one.','followup','item'],["When's that due?",'followup','due'],
  ['Move it to Monday','!brief'],
  ['I meant Bravo','followup','correction'],
  ['Please file this PDF in Drive','filing'],
  ['What date is today for us in Kansas City?','local_date'],
  ['What is the date in Tokyo?','!local_date']];
const zoom=[
  ['What did we agree on while you were muted?','this_meeting'],
  ['What did we agree in the previous meeting?','history'],
  ['And did we actually approve Friday?','followup|this_meeting'],["What's going on?",'roundup'],
  ['Look it up in our Confluence.','knowledge','preface'],
  ['What’s do next?','followup','deadline',null,{topic:'updates',lastReply:'Oak has a launch.'}],
  ['Well why don’t you check it','followup','verify',null,{topic:'updates',lastReply:'Oak has a launch.'}],
  ['Yes yes it is. Um anything else going on that you know of','roundup|followup','another',null,{topic:'updates',lastReply:'Oak has a launch.'}],
  ['What did the client wiki say about the handoff?','knowledge',null,'wiki'],
  ['Look at the wiki instead of Teamwork','knowledge|followup',null,'wiki']];

async function evaluate() {
  const rows=[];
  for(const [voice,list] of [[false,slack],[true,zoom]]){
    let index=0;
    await Promise.all(Array.from({length:3},async()=>{
      while(index<list.length){
        const [latestUtterance,route,detail,source,context]=list[index++];
        const start=Date.now();
        try{
          const decision=await judge({voice,dialogue:{latestUtterance,recentIssues:[],recent:[],context},
            signal:AbortSignal.timeout(5000)});
          const match=route.startsWith('!')?!decision.route.startsWith(route.slice(1)):route.split('|').includes(decision.route);
          const ok=match && (!detail||decision.detail===detail) && (!source||decision.sources.join()===source);
          rows.push({latestUtterance,ok,route:decision.route,detail:decision.detail,ms:Date.now()-start,voice});
        }catch(error){rows.push({latestUtterance,ok:false,error:error.name});}
      }
    }));
  }
  return {total:rows.length,overBudget:rows.filter(r=>r.ms>(r.voice?3500:2600)).length,misses:rows.filter(r=>!r.ok)};
}
if(require.main===module)evaluate().then(report=>{
  console.log(report);
  if(report.misses.length)process.exitCode=1;
});
module.exports={evaluate};
