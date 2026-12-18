# Recording walkthroughs

A verified staff member can send Nora a fresh private Slack DM such as "Can you make me a video showing how to set a Teamwork task to repeat weekly?" or "Make a video showing how to switch from Table to List and back in Teamwork in LimeLight Learn." The resulting video stays in the requesting DM. Review before forwarding.

For example, ask "Can you make a tutorial video for me on how to view my timesheet in Teamwork?" Nora starts in her own signed-in browser. She chooses visible navigation, tabs and view controls, rehearses, then repeats in a fresh browser context and checks the footage before narration. She can discover a new native tab when its visible name, application identifier and destination agree within the connected workspace.

For My timesheet, the browser supplies fictional projects, tasks and nonbillable entries to Teamwork locally. The planner can vary the examples. If the schedule is invalid, the worker has a checked example week. Sheet and Calendar use the same records. The editor can focus on a populated project, a blank day, daily totals and the weekly total. Other workspace screens retain the navigation mask. No demo time, expense, task or project is posted to Teamwork. Rehearsal and recording use separate contexts. Normal close, error, timeout and disconnect discard the session. A changed screen or unverified example stops recording.

Task demonstrations can customize the Website launch practice project, task list and task in memory for a particular lesson. Naming LimeLight Learn selects its onboarding practice task. Use only fictional data in these projects. The recording browser can change views, open a sample task, inspect details and preview available repeat choices. It can point at Apply. It cannot save, type arbitrary text or navigate to a supplied link. Creating permanent fixtures remains separate from a recording.

If Nora gets stuck on a Teamwork workspace screen, she can consult Teamwork help and try again using the controls she can see. The final recording is reviewed against the actual screens. For other workflows, include the procedure in the DM or name an accessible Confluence page. A general product tutorial can also use an approved vendor help article. Nora searches an index with a short topic, reads the cited article without account credentials and checks for changes before delivery. She labels illustrated walkthroughs and links the source when available. An illustration cannot satisfy a request specifically requiring real footage. If she cannot verify the steps she asks for more detail.

For a personal work walkthrough, try "Show me in a video how to find my tasks and read the latest comment in Teamwork." The recorder opens My work, verifies the task groups and opens a fictional task through the embedded My tasks view. It scrolls within the task panel and verifies two example comments. The exercise uses the existing practice project. A missing list or discussion blocks delivery.

## Browser tasks in Slack

Send a new one-to-one DM. Examples include "Compare the installation steps on these two pages" with the HTTPS links, "Use your browser to check which repeat options Teamwork training has" and "Use your browser to set Check the contact form in Teamwork training to low priority." Dedicated tools remain the first choice for supported work. The browser tool takes no model-supplied parameters. Only the verified original message can supply a task and starting destinations.

* Public reading uses up to three supplied HTTPS pages and six observations, including links within those sites. Each hop is checked before connecting. No cookies, page JavaScript, downloads, signed links or private connections. A site that needs a login, JavaScript or a challenge may have no usable content. The worker passes bounded text and link labels to the model. Public jobs have no dashboard screenshots.
* Signed-in Teamwork browsing uses the approved training views and requires current project membership and task visibility. Watch Nora shows validated crops only. A priority change on Website launch task 41936171 also requires edit-all-tasks. Other approved sites use the limited access described below.
* For a simple public form, include the direct URL and every exact value in the request. Only same-origin standard POST forms with a single unnamed submit control and supported non-sensitive fields qualify. Every submission requires operator review as well. Never put secrets, sensitive information or payment details in a request. Use the existing separate approval flow for email.
* Review the proposal, then send the exact approval or cancellation phrase as a new message in the same DM within 15 minutes. A bare yes never approves a browser job. For an external submission the requester approves first. A dashboard operator opens Nora Connections and clicks Refresh to review the requester, destination and values, then declines or confirms. Check the destination carefully. A successful HTTP response only confirms the site accepted the request.
* The service rechecks both messages, the audience and the target before sending. Editing or deleting the request can also suppress a receipt. A lost response is never a reason to send a change again without checking the destination. Changes made in another system between the last check and the write cannot be ruled out. Expired proposals are ineligible even before the collaboration cleanup pass. Job results and Slack messages may still contain the reviewed details.

## Approved sites and automatic fallback

For a public page, ask Nora to read, review or compare up to three HTTPS links in a direct message. A top-level mention in a verified private staff channel can trigger the same public read. Channel jobs cannot use saved logins or propose changes. If the audience changes before delivery Nora withholds the result.

For a page requiring sign-in, use a one-to-one DM. In the dashboard open Settings, Nora Connections, then Approve browser pages. Enter a dedicated least-privilege login, the exact HTTPS pages on a single site, and one Slack workspace/member pair per approved person. For example, use T123:U456. The operator is responsible for checking which pages and data those people can see. Keep personal, financial and sensitive records out of browser approvals. A stored inactive login never activates automatically.

The worker supports HTTP Basic and single-step HTML forms that post to the same sign-in page. It only signs in when an operator enrolls an account. It does not automate MFA, OAuth prompts, captchas, downloads or JavaScript-only applications. An expired session requires a fresh enrollment. Remove a saved approval to revoke it. The encrypted worker vault retains the session or Basic login. Page text is available to the model and the approved requester. Account secrets stay in the worker.

For read-only use leave the submission destination blank. To allow a simple form, list its exact HTTPS destination in the approved pages and in the submission field. The requester must confirm a specific proposal in their DM and an operator must separately approve it in Nora Connections. If authorization, the form or the destination changes, start over. An accepted submission may still need an independent check at the destination.

The existing worker, private delivery, durable jobs and browser lease are shared with walkthroughs. When changing supported actions, add a scoped command, exact request validator, current actor permission and target checks, review, execution receipt and tests. A planner instruction alone cannot enable a write.

## Nora Connections and the hosted worker

Open Settings, then Nora Connections. Connect Teamwork with the dedicated email and password for the training account. Save and test opens the Website launch project on the hosted worker. Enter a verification code only if prompted. A connected status means a scoped capture passed at the displayed time. Use Test for a new check. Pause clears the saved session and disables new recording. Enable then Test to sign back in. Replace login invalidates the old session. Remove deletes the local grant and stored account from the current vault. Use Teamwork itself to invalidate outstanding sessions at the provider. Logins saved through Store a login remain inactive.

The operator API requires both dashboard authentication factors configured, the signed operator header and a bearer header. Web Crypto seals credentials to an ephemeral worker key with a one-use ticket. The app relays only ciphertext. The worker stores AES-256-GCM encrypted accounts and browser state in /data/nora/connections.v1, separately from the Railway variable NORA_CONNECTIONS_KEY. Keep this random 32-byte base64 key exclusive to the worker and protect the service and backups. A lost key requires re-enrollment. Do not replace the key while records exist. No password retrieval tool or plaintext export is provided. A saved session is used only in ephemeral contexts. Only the Teamwork training session allows one automatic sign-in after expiry. Challenges, failed logins or changed pages require operator attention. No MFA seeds are stored.

Deploy browser-worker as its own Railway service with the directory as build root, the included Dockerfile, one replica, persistent /data volume and sleeping disabled. No public domain is needed. After the initial worker boot, run `gosu node node worker.js pair` in /app on the worker. Copy only the public key to NORA_BROWSER_PUBLIC_KEY on the app and redeploy it. Verify the hosted browser in Settings and check a project both before and after restart. Changes to the standalone worker require a separate deployment. Never mount a user's Chrome profile. No app API keys or other provider credentials belong on this service.

## Watch Nora

Open Settings, Nora Connections, Watch Nora before or during a Teamwork video request. The read-only viewer follows the current browser job, including a colleague's training recording. It shows the latest approved training view and marks the next control during rehearsal and recording. It does not show the private request, expose credentials, start a job, display account tests or affect the browser lease. Authentication, challenge pages, transitions and unapproved screens are excluded. The viewer is for signed dashboard operators only.

The server holds a single current image in memory for up to 12 seconds and discards it at the end of the lease or on disconnect. The read endpoint is uncached. The viewer polls only while open and visible, clearing its image on hide, close or loss of contact. Standby means no active browser recording. The private review, narration and video encoding can still be running after the browser closes.

On a fresh browser, a Table shell without the training task can fall back to List within the same approved project. Table walkthroughs are unavailable when Teamwork cannot show verified task rows. Never relax the iframe or unknown-content exclusions to capture a blank view.

## Alternative local development worker

Use a dedicated training login with access limited to the training projects. Install Chrome and Node 24. From browser-worker run the following commands.

1. Run `npm ci`, then `npm run login`. Sign in manually, check the training project and close the separate window. Never export the browser profile.
2. Run `node worker.js pair`. Set the printed public key as NORA_BROWSER_PUBLIC_KEY on the Nora service and deploy. Keep device.pem and the browser profile local in the user's NoraTraining application data directory.
3. Run `npm start` in the worker directory and check for Paired. Leave this computer awake and online. Start the worker again after a restart. For expired sessions stop the worker, repeat login and restart. Revoke by unsetting the public key and redeploying.

The worker initiates an outbound secure WebSocket to the production service. It signs a fresh challenge and leases one browser at a time. A single service instance owns the connection. An offline or busy worker cannot record. A disconnect discards the in-flight attempt. No automatic posting on reconnect.

## Boundaries and verification

The existing queue binds the signed request, audience and policy. Changes to the original message, staff access or destination block delivery. Only control names offered by the adapter can be selected. The planner sees the cropped training viewport and controls, rehearses up to six actions, then reopens the project and checks the replay. During walkthroughs the adapter blocks network writes, hides global navigation, checks visible labels and excludes unexpected overlays. Preference and recency requests are acknowledged locally. Teamwork may fetch other data available to the training account when loading its app. The capture checks are defense in depth. Never rely on them to sanitize a client project.

Cropped screen frames go to Nora and the configured vision model for planning and review. Each captured action gets its own narration. The existing voice checks, avatar, caption timing, isolated encoder, decode check and private upload apply. Real frames are held and zoomed to follow the explanation. No desktop or sign-in footage is recorded.

Operators can use `node scripts/prepare-training-project.js launch` or `creative` with the server-side Teamwork configuration to provision one nonbillable fictional scenario. This is a separate write operation. Run only once per approved scenario. Inspect the company, default membership, sample task and visibility before enabling it in the local adapter. Existing names and partial setup require inspection. Do not add client data, assignees or integrations. The planner cannot provision projects or supply IDs.

Run `node --test test/unit/browser-tasks.test.js test/unit/browser-worker.test.js test/unit/tutorials.test.js` and the repository suite. For live checks, confirm the task is unchanged and inspect both the destination screen and the narrated action. No real Slack delivery is required for local replay testing.
