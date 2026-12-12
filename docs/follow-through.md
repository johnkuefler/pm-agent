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

The five-minute review pass prioritizes corrections and uncertain outcomes, preserving private explicit feedback, verification and reset controls. No automated policy rewriting or global user profiling. The authenticated `/slack/conversations?quality=1` report adds `followThrough` counts. It checks the latest 250 audited Slack turns in 24 hours, up to 100 recent jobs, active post-call records and retained voice lookups. These are signals for investigation. Slack work still processing after two minutes and Zoom lookups still running after one minute are flagged. Jobs beyond their stated deadline or ten minutes without one are flagged. Intentional skips, interruptions and superseded requests do not represent unanswered DMs. Events Slack never delivered cannot be detected from this audit.

## Reviewing Slack and Zoom

Open **Slack log > Slack & Zoom quality** for the last 24 hours. Refresh reads the last saved pass. The log filters below the report can isolate suggested reviews and completion flags within the newest 250 matching audit records. Check the exchange, the source and any later receipt before treating a flag as a regression. Capture confirmed mistakes as anonymized test cases. A necessary question, a deferred acknowledgment or an approval request can leave completion unknown. Older stored ratings are preserved.

When there is eligible Slack text the reviewer normally samples one exchange. If three or more are waiting or the oldest is five minutes old, it attempts up to three sequential reviews within 18 seconds. An upstream error ends the batch. The remaining count covers eligible records inside the rolling sample only. No separate queue or reminders. The reviewer receives the eligible question, response and allowlisted flags. It can compare one preceding eligible exchange from the same person in the same DM or thread within one hour. An intervening speaker or ineligible turn breaks the pair. Explicit recaps and unrelated topics do not need to add detail. Estimated effort saved is a model judgment. The separate feedback counts reflect each retained receipt's latest explicit verdict in the past day. A private reset removes its contribution on the next pass.

Under **Answer checks and feedback**, restricted replies stay out of the text reviewer. For eligible delivered messages Nora keeps up to 128 short-lived keyed word and phrase sets in process memory, scoped by requester, destination and revision. They expire for comparison after an hour and disappear on restart. Similar wording can be useful, particularly for requested recaps. When cited material is available at answer time, a local check flags numbers absent from that material or no overlapping terms. Only boolean flags reach the Slack audit. Neither word overlap nor the existence of a link establishes accuracy. A shared receipt warrants investigation and cannot establish a duplicate external write.

## Agency questions

Nora uses the existing social appraisal to distinguish an incoming team from a client engagement. Organization answers can read Confluence or explicitly designated organization resources within the existing audience grants. Zoom uses the current appraisal if available without waiting on a second classification.

An operator can supply a dated private relationship correction through the collaboration store under `noteKey(origin)` in `src/runtime/brain/organization-context.js`. Store a topic, short factual context, current DM scope revision, timestamp and expiry in milliseconds. Recheck the actor and channel before setting it. Only a matching bound direct conversation can use it. The note expires or becomes invalid on a policy revision. It stays out of group, threaded and voice answers, automatic tool queries and saved reply history. Only newer topic-specific records can supplement it. No note confers authority or proves readiness.

The latency targets are under three seconds for a reply without a matching job, two seconds for a job acknowledgment and ten seconds from request to delivery of a completed meeting prep. Association requires matching requester, channel and inbound timestamp in the sampled jobs. Missing receipts are excluded from timing. The dashboard warns about sample caps.

Zoom counters flush on transport close. A reconnect can contribute multiple sessions to one meeting. The 1.5-second target includes measured caller silence before turn release plus elapsed time until first audible output at the relay. Lookup submission time excludes posting references. After submission the relay compares outgoing captions accompanied by audible output with the supplied answer. Detected interruptions, suppression, reset, silent turns and missing or oversized captions are excluded. A change in numbers, negation or wording can trigger a flag. Source comparisons cover the supplied answer. These checks can miss errors or flag paraphrases and cannot confirm playback on another device. Only numeric counts leave this comparison. No additional transcript, audio or meeting content goes to the reviewer. Coverage starts with instrumented calls.

The weekly view replaces overlapping hours of aggregate counters in a single expiring collaboration record. The newest 168 closed UTC hours and preceding 168 show coverage separately. Partial boundary hours, missing history and truncated periods are excluded. Compare corresponding fractions once coverage is adequate. The evaluator sends no notifications, retries no actions and changes no preferences or permissions.

## Recovery and release checks

The existing jobs table gains a nullable delivery record and a partial index. An old completed row has no delivery record and will never be replayed. New private requests use deterministic job IDs. The queue requires durable storage. A portfolio read can resume once after a restart within 30 minutes. External writes are never blindly replayed. The original signed DM must still match the source hash for a portfolio result, and changed source fingerprints or revoked permissions block delivery. The source check expires after one hour.

The worker stores the result and pending delivery together. A delivery claim precedes the Slack call. Only explicit rate limits reopen a send, up to three attempts. The existing review cycle recovers up to four eligible deliveries per pass for two hours. A crash during send, a timeout or a missing receipt requires checking Slack history before any manual retry. A receipt for a failure notice confirms communication only. A Zoom task needs Teamwork readback to be verified.

Run `node --check server.js`, `node --test --test-concurrency=1 "test/contract/*.test.js"`, then `npm test`. The anonymized regression scenarios in `test/unit/follow-through.test.js`, `private-delivery.test.js`, `spoken-tasks.test.js`, `slack-thread-turns.test.js` and `social-brain.test.js` cover double delivery, restart recovery, opt-out, changed access, conflicting speakers, corrections and silence. No production credentials are required.
