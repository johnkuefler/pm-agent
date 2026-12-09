# Nora’s emotion controls

The December 2026 emotion map describes thirteen hypotheses about how Nora should work. The runtime implements them for agency brief refreshes, scoped knowledge answers in Slack and Zoom, and feedback on sourced answers in private Slack DMs. The existing meeting delivery model handles prosody. There is no additional model call to compute the thirteen signals.

## Updating a control

The rules and temperature scaling live in `src/runtime/brain/affect/policy.js`. The other files in that directory apply them to retrieval, background work and verified feedback. The surrounding application supplies observations and continues to own authorization, financial filtering, action approvals, and final delivery. Personal feedback never enters meeting prompts.

Use the existing dashboard temperature. Zero selects ordinary deadline ordering, ordinary source reads and manual repair. Levels 1 through 10 scale the optional behaviors. Discrete choices such as checking one or two citations change at thresholds. Work already underway uses its starting temperature. Set `NORA_AFFECT_DISABLED` to comma-separated lowercase signal names to disable individual behaviors, or `all` to disable all thirteen while keeping the voice style setting. Reconfigure the service to change the environment override.

| Signal | Evidence and effect | Recovery or limit |
| --- | --- | --- |
| Desire | A delivered brief raises the estimated value of refreshing that client. Probability of a successful refresh and number of source reads affect priority. | Demand halves every four hours. Overdue work outranks the bounded adjustment. |
| Pleasure | An independent helpful or repaired verdict closes optional personal rechecks on that answer thread and increases the near-term value of the approach. | At most one hour of suppression. Explicit rechecks and risk-based checks still run. |
| Surprise | The worker records its probability before a refresh. A confident miss increases the update and can trigger an earlier retry. | A new observation replaces the surprise. Its effect on the forecast fades toward the prior. |
| Curiosity | Uncertainty about an open brief refresh, estimated information gain and read cost can break a priority tie. | Each outcome updates the estimate. Only work already due is eligible. |
| Fear | A consequential evidence question triggers a fresh comparison of cited records. Irreversibility, likely impact and destination reach set the depth. | At most three independent reads in parallel. Changed evidence blocks that answer. |
| Stress | Sustained due work relative to capacity reduces simultaneous optional refreshes. | Load has a one-day half-life. The ordinary per-cycle work cap and every access check still apply. |
| Frustration | Identical failed reads in one turn stop after a bounded number of attempts. Another authorized source or method remains available. | Verified progress on that source resets its failures. A new turn gets a new budget. |
| Disgust | A verified source identity mismatch rejects the record and temporarily quarantines its permission-scoped source. Operators get an opaque incident key in logs. | Quarantine lasts up to one hour and survives restart. An ordinary empty search or provider timeout does not quarantine a source. |
| Trust | Independent feedback on Nora’s work adjusts optional citation rechecks for that requester. Misses reduce the score faster than helpful outcomes raise it. | The adjustment fades. The requester can inspect and reset their private feedback. No permissions or approvals change. |
| Guilt | An author reports rework on an exact answer Nora delivered to them. A fresh check of that question takes priority, under current permissions. | A successful read alone cannot close the repair. The requester must confirm it. |
| Sadness | Repeated negative forecast errors for the same client brief lengthen its retry interval. | A successful refresh clears losses. Other clients keep their own schedules. Retry delay is capped at 25 minutes. |
| Calm | Repeated authorized reads reuse the same turn’s evidence. Repeated calls that gain nothing end optional tool exploration. | New evidence resets the repetition count. A new turn, a permission change or an explicit verification bypasses reuse. |
| Fatigue | Backlog and elapsed time since consolidation promote the oldest due brief for a fresh synthesis ahead of other work. | Debt clears after that brief refresh succeeds or the due queue empties. |

Verified private Slack feedback belongs to the same requester, DM and delivered message. In a thread on a sourced answer, use “that answer helped”, “your answer caused rework”, “recheck this answer”, or “that fixed it”. In the DM, use “show my answer feedback” or “reset my answer feedback”. Nora keeps up to 24 delivered question receipts per private DM for 30 days. Reporting rework is the requester’s assessment of that answer. It is never an assessment of the person.

Each client brief retains seven daily buckets of refresh count, successes and summed Brier errors for its pre-recorded probability and a fixed 0.75 baseline. These anonymous counts support a calibration comparison after enough outcomes accumulate.

## Verification

Run `node --test test/unit/affect-map.test.js` for per-signal ablations, the ordinary baselines, temperature coverage, audience boundaries, and failure recovery. Run `npm test` for the application suite. Use `scripts/compare-meeting-expression.js --deployed` with approved audio fixtures to check the production relay. A field claim such as fewer overdue projects per week requires measured deployment outcomes over time. A passing replay verifies a decision on its inputs.
