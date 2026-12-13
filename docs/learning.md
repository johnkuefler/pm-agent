# Nora Learning

Dashboard operators can open [Learning](/#learning). The API requires both the API key and a signed operator session. An unsigned dashboard cannot make a decision. Approval is always manual.

## How it works

- The existing five-minute review identifies possible issues. At or after 02:00 Central, the learning job examines at most six eligible flags from the previous day, including up to three Zoom exchanges. It can also run on request. A lease and short-lived receipt hashes protect against duplicate work. No meeting is joined and nobody is messaged.
- The same model provider used for evaluation receives one bounded, screened exchange at a time. It invents an unrelated scenario with mock evidence. A second review checks privacy and relevance. Financial, contact, link, credential, size and verbatim-copy checks reject ineligible material. These filters reduce risk but cannot guarantee anonymization. The learning record contains no raw transcript or original chat log.
- The dashboard distinguishes shared behavior, source problems and personal preferences. Verify source problems at the authorized source. Use the existing private preference controls for personal feedback. Neither category can update shared guidance. A dismissed flag creates no lesson.
- A conversation model looks for a shared skill in up to six recent fictional examples. It can propose one replacement sentence within the original length. No example enters the runtime prompt. The permanent dignity guidance, permissions, tool validation and emotional controls are separate. Only consumers of the live care guidance pick up changes. The thread classifier and already-running Zoom sessions keep their existing instructions.
- Confirm an example to save it as a regression test. Unconfirmed examples roll off the weekly list. At or after 04:00 Central on Sunday, or on request, compare a pending replacement with the active sentence. Each pass uses six fixed checks, the proposal examples and up to six rotating confirmed cases. Existing tests stay in the archive. A failed proposal cannot be approved. The next nightly study can use its blind comparison losses to draft one different replacement. That revision must pass a new comparison. Further revisions require fresh evidence. Passing proposals wait for an operator.
- Both answers use the same conversation model with Slack or voice guidance and identical mock evidence. This tests text behavior without real writes, tools or voice playback. A different assigned model judges the randomized pair blind. Approval requires at least one win, zero losses, no missed expectations or safety flags, and median response time within 25 percent plus 250 ms of the baseline. Timings measure simulated generation. A single comparison is a screen for regressions, not proof of better performance in real use.

## Operator decisions

Check the examples, rationale, blind results and both versions before approving. The server checks the current version, proposal ID, exact sentence and trial age and model identities. Approval replaces one sentence for subsequent conversations. It does not tune model weights. Version history can restore any previously active sentence. Other replicas refresh in the background. No new provider call or database read is on the response path.

The dashboard shows flag counts and denominators, weekly coverage and a snapshot before each release. After a full day, increases in uncapped flag rates with at least five assessable samples in each window warrant inspection. Differences in traffic can move those rates. An operator decides whether to roll back. Learning never messages the team, starts a task or grants itself access.

Review failure leaves production behavior in place. Check model availability and the learning scheduler before retrying. Run `node --test test/unit/learning.test.js` for isolated tests, then the normal contract and full suites before shipping.
