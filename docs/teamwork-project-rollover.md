# Rolling a Teamwork project forward

Start in a one-to-one Slack DM with Nora. Give the existing destination project, the source project, and only the changes you want. For example, with illustrative IDs:

> Move tasks 101 and 102 from project 10 directly into Backlog list 21 in project 20.
> In project 20, delete duplicate tasks 202 and 203 in Admin list 22 covered by the existing monthly series.
> Copy the shared task Table columns from project 10. Create a repeating $3,000 monthly time and materials budget on project 20 starting January 1, 2027.

Nora checks project admin access and returns a private review. Verify the project, lists, tasks, surviving recurring tasks, shared columns, and any budget details. Reply in the same conversation with the exact confirmation shown within 15 minutes. To cancel, replace `Confirm` with `Cancel`. A new review replaces a pending one. The model cannot confirm the request.

You can describe changes to a pending review in your own words. For example, “Keep January’s AM and PM tasks repeating monthly, remove the duplicates and move the selected backlog tasks to next year’s backlog.” Nora checks the existing monthly schedules and limits the new review to the requested work within the saved selection. Ask for `show task IDs` to see exactly which tasks will move, stay or be deleted. Checking a recurring schedule alone does not queue changes.

## Scope

- Direct moves preserve existing IDs. Name up to 50 open, editable top-level tasks from the source project. Their children follow. Use the [parent task workflow](teamwork-subtask-moves.md) for nesting.
- Cleanup accepts up to 50 explicit duplicate IDs in one list with up to 250 tasks. Each must match exactly one active monthly series covering that whole calendar month. A child, logged time, comment, attachment, or changed record can stop cleanup. There is no general delete tool.
- A budget requires financial approval and budget management permission. This creates one monthly USD time and materials budget for billable time, beginning on the first of a month with no stop date. It cannot overwrite an existing budget.
- The shared Table layout applies to all project members who use the shared view. Nora copies visibility and order. Personal filters and widths remain separate. The source must already have a shared layout.

## Verification and recovery

Confirmation queues a single background job. The worker rechecks access and the preview, paces API calls and verifies each change by reading it back. The budget and shared layout use the request formats of Teamwork's web client. Treat any incompatible provider response as unverified.

A batch can finish partially. Check the result in the original DM and inspect the named step in Teamwork before requesting a fresh review for any remaining items. Prior successes are retained. A lost response, restart or uncertain write never triggers an automatic replay.

Run `node --test test/unit/teamwork-rollover.test.js` locally to exercise the signed Slack path, deferred worker and provider simulations without writing to Teamwork.
