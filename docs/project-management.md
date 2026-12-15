# Delegated project management

Nora uses the existing scheduler, collaboration store, staff directory, agency context and model assignments. There is no second bot. A project owner change alone grants no delegated actions. The Projects tab lists unconfigured assignments found by the hourly owner check. A dashboard operator must enroll each project with an agreed charter and audience.

## Setup

Give the PM service a separate NORA_PM_TEAMWORK_API_KEY for Nora's Teamwork user. Leave TEAMWORK_API_KEY unchanged. The original identity is used for staff directory reads and verifying the sponsor's view of private lists. Never put credentials in project settings. For private review the sponsor must match that account.

Use the dashboard session's operatorApi on /admin/brain/pm. GET returns operational counts, version, review state, pending count and receipt status only. POST accepts JSON with action configure, version (0 for new), and config. Verify authorization to process the project with the configured Anthropic models before enrollment. Example with fictional identifiers:

```json
{
  "action":"configure", "version":0,
  "config":{
    "project":"100", "nora":"200", "person":"300", "team":"T1", "sponsor":"U3",
    "mode":"shadow", "charter":"Coordinate delivery and escalate release decisions.",
    "allow":["escalate","nudge","status","annotate","create"],
    "lists":["400"], "privateLists":["500"], "maxWrites":2, "maxMinutes":60,
    "channel":"C1", "channelName":"project", "broadcast":true, "timezone":"America/Chicago"
  }
}
```

The channel is optional. Verify the bot and sponsor are members. A public workspace channel requires explicit broadcast and only receives totals of shared tasks. A private channel requires current staff and project membership of all recipients. Slack Connect is excluded. The sponsor-only lane combines approved private lists visible to both accounts, recent human channel posts, and, when available, mapped wiki and Fleet evidence plus meeting excerpts that pass existing attendance checks. Those inputs can prompt a private escalation only. The shared planner sees project-visible Teamwork work. The service never expands list access.

## Modes and controls

- Shadow reviews without delivery or changes, even before ownership transfer.
- Assisted requires exact approval per action and active ownership.
- Acting performs only delegated actions while Nora owns the project. New automatic tasks require an existing open task, a permitted list, explicit dates and estimate, and Nora as assignee. Appending factual task descriptions is allowed only when enabled. Moving a date or assigning another person requires approval. Client, money and scope proposals record decisions only. This service cannot email clients, change budgets or access, mark work accepted, or modify private tasks.
- Change mode by reconfiguring with the current version. Pause, resume or request review from Projects. The review button queues work. An unconfirmed provider outcome pauses automation. Reconcile the exact action in the provider, then reconfigure with its returned reconcile ID as config.reconciledKey. No blind retries.

Ask in a private Slack DM using the project name, for example “How’s the launch looking?” or “What do you need from me?” Continue with a short follow-up like “What about QA?” The sponsor can ask to pause or resume project management, review a proposal, accept or decline it and give feedback in ordinary language. No project ID or command is needed.

A project-wide pause or restart shows its scope first. Confirm the exact question in the same DM within ten minutes. For task proposals, reply directly after the offer, within an hour and before the proposal expires. Another message, edit, changed evidence or changed project access invalidates that confirmation. Private details stay in the verified sponsor DM. The underlying operator controls and explicit legacy commands remain available.

## Monitoring

Check about every 15 minutes, or sooner after an effect. Changed evidence, day rollover, feedback and manual refresh drive planning. The model sees all open work, linked and changed closures, up to 20 other closures and 80 comments. Counts cover the complete accessible inventory. The quality report counts activity and feedback without copying content. A flagged closure records prior risk, not causality. Coverage gaps are shown on Projects.

Outreach is restricted to weekdays 9 to 5 in the configured zone and recipient's zone for DMs. At most one proactive message per destination per project in a rolling day. A single worker reserves each effect, verifies the provider response and stops on an ambiguous outcome. Review stale checks, unavailable sources, permission issues and the underlying human decisions in the sponsor DM. Transferring ownership away disables acting on the next check. Pause before a planned transfer.

Run node --test test/unit/pm.test.js and npm test. Provider tests use isolated fixtures. For release use shadow first, verify both read scopes and project counts, then enroll acting, transfer ownership and verify the next scheduled pass. Do not seed work or message the team to prove delivery.
