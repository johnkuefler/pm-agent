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

The channel is optional. Verify the bot and sponsor are members. A public workspace channel requires explicit broadcast and only receives totals of shared tasks. A private channel requires current staff and project membership of all recipients. Slack Connect is excluded. The sponsor-only lane combines approved private lists visible to both accounts, recent human channel posts, and, when available, mapped wiki and Fleet evidence plus meeting excerpts that pass existing attendance checks. Those inputs stay in the sponsor lane, including delegated delivery reviews. The shared planner sees project-visible Teamwork work. The service never expands list access.

## Workflow stages

Each PM read resolves the stages on visible Teamwork tasks from the corresponding workflow. The delivery model evaluates both stage meaning and individual readiness. A missing assignee, due date or estimate alone does not make an item actionable. Review handoffs remain open for monitoring and signoff. When feedback returns, the next review evaluates the new evidence and stage. A missing stage directory holds affected work out of scheduling. A task explicitly marked unstaged remains distinguishable from unavailable data.

Stage changes invalidate previous plans and pending actions. Sponsor DMs use stage totals from the current visible lists and show the same stage evidence alongside matched GitHub activity. A merge does not establish client acceptance.

## Modes and controls

- Shadow reviews without delivery or changes, even before ownership transfer.
- Assisted requires exact approval per action and active ownership.
- Acting performs only delegated actions while Nora owns the project. New automatic tasks require an existing open task, a permitted list, explicit dates and estimate, and Nora as assignee. Appending factual task descriptions is allowed only when enabled. Without a delivery grant, moving dates and assigning people require approval and private tasks are read-only. Client, money and scope proposals record decisions only. The service cannot email clients, change budgets, change access or archive a project.
- Change mode by reconfiguring with the current version. Pause, resume or request review from Projects. The review button queues work. An unconfirmed provider outcome pauses automation. Reconcile the exact action in the provider, then reconfigure with its returned reconcile ID as config.reconciledKey. No blind retries.

Ask in a private Slack DM using the project name, for example “How’s the launch looking?” or “What do you need from me?” Continue with a short follow-up like “What about QA?” The sponsor can ask to pause or resume project management, review a proposal, accept or decline it and give feedback in ordinary language. No project ID or command is needed.

A project-wide pause or restart shows its scope first. Confirm the exact question in the same DM within ten minutes. For task proposals, reply directly after the offer, within an hour and before the proposal expires. Another message, edit, changed evidence or changed project access invalidates that confirmation. Private details stay in the verified sponsor DM. The underlying operator controls and explicit legacy commands remain available.

## Delegated delivery

Add an optional delivery object to the operator configuration. First POST `{"action":"preview","config":...}` through the authenticated Projects endpoint. It ranks real work and checks capacity without creating a project record, writing to Teamwork or sending messages. Confirm the owner and review gaps before configuring. Removing delivery stops future scheduling and assignments. Existing tasks and invitations remain.

```json
{
  "worker": "<sponsor Teamwork ID>",
  "workLists": ["<approved shared delivery list>"],
  "watchLists": ["<shared list to track only>"],
  "qaLists": ["<approved private QA list>"],
  "maxOpen": 3,
  "dailyMinutes": 120,
  "daysOff": [],
  "meetings": true
}
```

The model ranks live work. The scheduler respects existing owners, dependencies, the project deadline, weekdays, days off, calendar conflicts and estimated workload across projects. Only minutes are retained from unrelated projects. It can give unowned work to the verified sponsor, with at most one item awaiting an estimate. It dates ready work and replans missed dates it previously set. Forecasts are tentative until verified in Teamwork. Ask for the plan or capacity gaps in the sponsor DM.

For private QA both accounts must retain access. A fix prompts retesting. Closing needs an explicit successful retest and acceptance from the assigned sponsor on that task, independently checked. A later confirmed regression can reopen it. A private signoff request follows completion of the tracked work and project milestones. GitHub evidence cannot replace this acceptance step.

If Nora's calendar lacks scheduling rights, the verified worker's existing calendar connection supplies only their own free/busy intervals. The calendar_invites gap disables working sessions. Staff tokens never create project invitations. Reconnect Nora's own Google account in Admin to restore that permission.

When enabled, an unresolved written attempt at least a day old can lead to a 20-minute internal Google Meet with the sponsor, at most once in a rolling week. Nora uses her own mailbox and the existing Recall meeting service. The invite links to the task. The spoken opening uses no private QA text. Post-call evidence is subject to the existing attendee checks. An unverified transcript cannot supply acceptance.

## Optional GitHub progress

Bind one private repository in the operator configuration with `github: {repo, id, owner}`. Use the exact owner/name and numeric repository and owner IDs. The verified Teamwork sponsor is the sole DM audience. Remove the binding to disconnect. No GitHub credentials are stored in Nora.

The repository's `.github/workflows/nora-progress.yml` submits a bounded view of recent commits, pull requests, workflow results and deployment statuses. GitHub signs the body digest in the OIDC audience. The receiver at `POST /webhook/pm-github` checks GitHub's signature and issuer, repo, owner, branch, workflow path and time window. It rejects altered payloads and ignores older snapshots. It never accepts an API URL, executable operation or credential from a report.

Conduity sends a snapshot on pushes to branches with the workflow and rechecks after the build. The hourly and completion triggers begin once the workflow reaches the default branch. A two-hour gap marks progress stale. The sponsor can ask about historical evidence for up to seven days. Stale snapshots do not inform new assignments. Check the last observation time under Projects. A merged change, a successful build and a specific environment deployment are distinct observations. Use explicit Teamwork references to link records and verify other matches before relying on them.

## Monitoring

Check about every 15 minutes, or sooner after an effect. Changed evidence, day rollover, feedback and manual refresh drive planning. The model sees all open work, linked and changed closures, up to 20 other closures and 80 comments. Counts cover the complete accessible inventory. The quality report counts activity and feedback without copying content. A flagged closure records prior risk, not causality. Coverage gaps are shown on Projects.

Outreach is restricted to weekdays 9 to 5 in the configured zone and recipient's zone for DMs. At most one proactive message per destination per project in a rolling day. A single worker reserves each effect, verifies the provider response and stops on an ambiguous outcome. Review stale checks, unavailable sources, permission issues and the underlying human decisions in the sponsor DM. Transferring ownership away disables acting on the next check. Pause before a planned transfer.

Run node --test test/unit/pm.test.js and npm test. Provider tests use isolated fixtures. For release use shadow first, verify both read scopes and project counts, then enroll acting, transfer ownership and verify the next scheduled pass. Do not seed work or message the team to prove delivery.
