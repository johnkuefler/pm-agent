# Rolling a Teamwork project forward

DM Nora the project names and the changes you want. For example,

> Move the selected tasks from the Website Retainer 2026 backlog to the Website Retainer 2027 backlog. Remove the duplicate AM and PM tasks in Admin and keep January’s monthly tasks.

Nora checks access, the selected tasks and the recurring schedules. If you have already selected the tasks in this conversation, a clear instruction can start that work directly. Nora checks the selection again before making any changes.

When Nora asks “Should I go ahead?”, reply “yes” or “go ahead” in the same DM or thread. Say “no” to cancel. A short reply only applies to the question immediately above it. After 15 minutes Nora checks the project again before asking for a fresh decision. You can change the request in your own words. Nora also accepts confirmations copied from older messages, including Slack’s formatting.

Use names or links to identify tasks. If you need the underlying numbers, ask “show task IDs”. Checking a recurring schedule alone never deletes anything.

## Scope

- Direct moves preserve existing IDs. Name up to 50 open, editable top-level tasks from the source project. Their children follow. Use the [parent task workflow](teamwork-subtask-moves.md) for nesting.
- Cleanup accepts up to 50 explicit duplicate IDs in one list with up to 250 tasks. Each must match exactly one active monthly series covering that whole calendar month. A child, logged time, comment, attachment, or changed record can stop cleanup. There is no general delete tool.
- A budget requires financial approval and budget management permission. This creates one monthly USD time and materials budget for billable time, beginning on the first of a month with no stop date. It cannot overwrite an existing budget.
- The shared Table layout applies to all project members who use the shared view. Nora copies visibility and order. Personal filters and widths remain separate. The source must already have a shared layout.

## Verification and recovery

An authorized request queues a single background job. The worker rechecks access and the preview, paces API calls and verifies each change by reading it back. The budget and shared layout use the request formats of Teamwork's web client. Treat any incompatible provider response as unverified.

A batch can finish partially. Check the result in the original DM and inspect the named step in Teamwork before requesting a fresh review for any remaining items. Prior successes are retained. A lost response, restart or uncertain write never triggers an automatic replay.

Run `node --test test/unit/teamwork-rollover.test.js` locally to exercise the signed Slack path, deferred worker and provider simulations without writing to Teamwork.
