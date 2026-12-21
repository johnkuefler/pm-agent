'use strict';

// Public descriptions only. Never pass executors, scopes, account identifiers
// or MCP descriptions to the channel models.
function slackCapabilities({teamwork,calendar,video,filing,timeBilling,browser,knowledge},factsOnly=false) {
  const names=new Set(teamwork.map(t=>t.definition.name));
  const actions=[
    ['teamwork_create_project','create projects from a project name, client and scope'],
    ['teamwork_create_tasklist','create task lists'],
    ['teamwork_create_milestone','create milestones'],
    ['teamwork_apply_project_plan','build out a project plan with tasks'],
    ['teamwork_list_tasks','check tasks'],
    ['teamwork_update_task','update tasks, including clearing start dates, due dates or both'],
    ['teamwork_add_comment','add comments'],
    ['teamwork_complete_task','complete tasks'],
    ['teamwork_reopen_task','reopen tasks']
  ].filter(([name])=>names.has(name)).map(([,description])=>description);
  const facts=[
    actions.length && 'In Teamwork you can '+actions.join(', '),
    names.size && timeBilling?.attach && timeBilling?.inbound && 'You can move time entries between Teamwork projects or change their billability after a private review and requester confirmation',
    knowledge && 'You can look up connected knowledge sources. Only a successful read confirms that a particular record is accessible',
    browser && (browser.ready() ? 'A browser is available for approved workflows' : 'The browser is busy or disconnected right now. This does not disable non-browser tools'),
    calendar?.handle && 'In a staff DM with a connected calendar you can find openings and book, move or cancel meetings',
    video?.request && 'In a verified staff DM you can prepare narrated tutorial videos',
    filing?.followup && 'In a DM you can file an attached PDF in an authorized Drive folder'
  ].filter(Boolean);
  if(factsOnly)return facts;
  return 'For questions about your own abilities, these are supported Slack workflows even when this reply has no tools. '+
    (facts.length ? facts.join('. ')+'. ' : 'No workflows confirmed here. ')+
    'Access and approvals still apply. Never infer individual access, rollout dates, upgrades in progress or completed actions. Absence means unknown, never a denial. A capability question authorizes no action. '+
    'Answer in two short sentences maximum. First name only the specific ability in first person using the verb above (e.g. create, never "set up"). Then, if useful, say what to DM you privately. Stop there. No public details, promises, feature lists, blanket caveats or upgrade commentary.';
}

module.exports={slackCapabilities};
