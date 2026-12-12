# Nora follow-through

## What a teammate can ask in a private Slack DM

- “Could you pull together a briefing for Oak and Maple?”
- “Prepare a report for Oak and Maple by 2027-01-04 at 14:00 CT: what’s blocked and who owns it?”
- “What are you working on for me?”
- “What do you still owe me?”
- “Stop nudging me.” or “Flag risks for me.”

Use the client directory names or configured aliases. For one client, use “background brief” to explicitly queue the work. For two to five clients, use a comma or “and” between names. An optional deadline uses YYYY-MM-DD and 24-hour Central time, defaulting to the end of that day. The job starts as soon as capacity allows. An optional question after a colon runs targeted synthesis against the same bounded, dated sources. These are snapshots from the existing client sync. Private meeting records never enter this batch.

The assignment requires a signed, top-level private message and a verified audience. Nora sends a single acceptance after enqueue and one combined result. Ask for progress when useful. She sends no periodic check-ins, overdue reminders or automatic check-ins on silence. A status request covers up to six recent background jobs in this DM over seven days and up to four confirmed post-call tasks still in the two-day Zoom task store. It does not infer commitments from model prose or a meeting transcript.

## What runs automatically

The existing Teamwork refresh reserves room for an explicit blocked task within the six-record project sample. Deadline queries keep their original order. Visibility and financial filtering run before selection. A requested private overview or meeting prep can include one cited note. The optional note is limited to once per requester, client and item over 24 hours. A meeting concern additionally requires the proactive preference, verified attendance, an exact transcript excerpt from the last week and a final access check. It is described as historical. A user requesting minimal initiative suppresses optional notes and banter. No risk creates a task or sends a separate message.

The five-minute review pass uses its existing model budget. It prioritizes corrections and uncertain outcomes, preserving private explicit feedback, verification and reset controls. No automated policy rewriting or global user profiling. The authenticated `/slack/conversations?quality=1` report adds `followThrough` counts. It checks the latest 250 audited Slack turns in 24 hours, up to 100 recent jobs, active post-call records and retained voice lookups. These are signals for investigation. Slack work still processing after two minutes and Zoom lookups still running after one minute are flagged. Jobs beyond their stated deadline or ten minutes without one are flagged. Intentional skips, interruptions and superseded requests do not represent unanswered DMs. Events Slack never delivered cannot be detected from this audit.

## Recovery and release checks

The existing jobs table gains a nullable delivery record and a partial index. An old completed row has no delivery record and will never be replayed. New private requests use deterministic job IDs. The queue requires durable storage. A portfolio read can resume once after a restart within 30 minutes. External writes are never blindly replayed. The original signed DM must still match the source hash for a portfolio result, and changed source fingerprints or revoked permissions block delivery. The source check expires after one hour.

The worker stores the result and pending delivery together. A delivery claim precedes the Slack call. Only explicit rate limits reopen a send, up to three attempts. The existing review cycle recovers up to four eligible deliveries per pass for two hours. A crash during send, a timeout or a missing receipt requires checking Slack history before any manual retry. A receipt for a failure notice confirms communication only. A Zoom task needs Teamwork readback to be verified.

Run `node --check server.js`, `node --test --test-concurrency=1 "test/contract/*.test.js"`, then `npm test`. The anonymized regression scenarios in `test/unit/follow-through.test.js`, `private-delivery.test.js`, `spoken-tasks.test.js`, `slack-thread-turns.test.js` and `social-brain.test.js` cover double delivery, restart recovery, opt-out, changed access, conflicting speakers, corrections and silence. No production credentials are required.
