'use strict';

// Reviewed procedures use fictional data and a fixed example. The model
// selects a lesson, never coordinates, executable instructions or a URL.
const teamwork={
  kind:'teamwork',title:'Repeating tasks in Teamwork',
  url:'https://support.teamwork.com/projects/project-sections/working-with-repeating-tasks',
  // Reference clock for the animated controls. Each recorded chapter
  // stretches just its own part of the demonstration.
  markers:[0,11.6,21.43,31.2,44.14,50.93,61.625],
  lines:[
      "Hey team, it’s Nora! Let’s say we’re launching a new website on Monday, and we want to check the contact form every day through Friday. Here’s how to set that up once in Teamwork.",
      "First, open the task. See the due date? I’ve set mine to Monday, January fourth. If yours is blank, add a due date first. That’s what lets you turn on repeats.",
      "Now, up here on the right, click the two curved arrows. Open the dropdown that says “Does not repeat” and choose “Daily.”",
      "Here’s the part I’d double-check. We only need this for launch week, so I’ll choose “Ends on” and pick Friday, January eighth. Four more checks, plus Monday’s, gives us five. Click Apply.",
      "To check your work, hover over those arrows again. There’s Tuesday through Friday, right where we want them.",
      "And if you only see Monday’s task in your list, you’re good! Teamwork creates the next one when you mark this one complete. That’s it. Happy launch week!"
  ]
};
const slack={
  kind:'slack',title:'Schedule a Slack message',
  url:'https://slack.com/help/articles/201457107-Send-schedule-and-draft-messages',
  lines:[
    'Hey team, it’s Nora! Got an update ready tonight that can wait until morning? Here’s how to schedule it in Slack on your computer.',
    'First, open the channel or direct message. I’ll use our sample launch channel. Under Messages, type your update and leave it in the message box.',
    'Look beside the send button. Click the little scheduling icon there. Pressing Enter would send the message right away.',
    'Pick the time you want it to go out. I’ll choose tomorrow morning. Check the day and time before you confirm.',
    'To double check, open Drafts and sent in the sidebar. Choose Scheduled. There’s our message, and we can hover over it if we need to make a change.'
  ]
};
module.exports={teamwork,slack};
