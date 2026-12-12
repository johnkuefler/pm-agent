# Recording Teamwork walkthroughs

A verified staff member can send Nora a fresh private Slack DM such as "Can you make me a video showing how to set a Teamwork task to repeat weekly?" or "Make a video showing how to switch from Table to List and back in Teamwork in LimeLight Learn." The resulting video stays in the requesting DM. Review before forwarding.

The default is the fictional Website launch project. Naming LimeLight Learn selects its onboarding practice task. Use only fictional data in these projects. The recording browser can change views, open a sample task, inspect details and preview available repeat choices. It can point at Apply. It cannot save, type arbitrary text, navigate to a supplied link or run general browser jobs. Unsupported requests may be declined. Slack scheduling illustrations and Confluence checklists still use their existing separate formats.

## One-time setup on the training computer

Use a dedicated training login with access limited to the training projects. Install Chrome and Node 24. From browser-worker run the following commands.

1. Run `npm ci`, then `npm run login`. Sign in manually, check the training project and close the separate window. Never export the browser profile.
2. Run `node worker.js pair`. Set the printed public key as NORA_BROWSER_PUBLIC_KEY on the Nora service and deploy. Keep device.pem and the browser profile local in the user's NoraTraining application data directory.
3. Run `npm start` in the worker directory and check for Paired. Leave this computer awake and online. Start the worker again after a restart. For expired sessions stop the worker, repeat login and restart. Revoke by unsetting the public key and redeploying.

The worker initiates an outbound secure WebSocket to the production service. It signs a fresh challenge and leases one browser at a time. A single service instance owns the connection. An offline or busy worker cannot record. A disconnect discards the in-flight attempt. No automatic posting on reconnect.

## Boundaries and verification

The existing queue binds the signed request, audience and policy. Changes to the original message, staff access or destination block delivery. Only control names offered by the adapter can be selected. The planner sees the cropped training viewport and controls, rehearses up to six actions, then reopens the project and checks the replay. The adapter blocks network writes, hides global navigation, checks visible labels and excludes unexpected overlays. Preference and recency requests are acknowledged locally. Teamwork may fetch other data available to the training account when loading its app. The capture checks are defense in depth. Never rely on them to sanitize a client project.

Cropped screen frames go to Nora and the configured vision model for planning and review. Each captured action gets its own narration. The existing voice checks, avatar, caption timing, isolated encoder, decode check and private upload apply. Real frames are held and zoomed to follow the explanation. No desktop or sign-in footage is recorded.

Operators can use `node scripts/prepare-training-project.js launch` or `creative` with the server-side Teamwork configuration to provision one nonbillable fictional scenario. This is a separate write operation. Run only once per approved scenario. Inspect the company, default membership, sample task and visibility before enabling it in the local adapter. Existing names and partial setup require inspection. Do not add client data, assignees or integrations. The planner cannot provision projects or supply IDs.

Run `node --test test/unit/browser-worker.test.js test/unit/tutorials.test.js` and the repository suite. For live checks, confirm the task is unchanged and inspect both the destination screen and the narrated action. No real Slack delivery is required for local replay testing.
