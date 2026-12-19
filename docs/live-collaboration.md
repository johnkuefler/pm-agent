# Nora live collaboration

## Participant quick start

1. DM Nora a question. Ask follow-ups in the same DM or Slack thread.
2. Use `/nora meet` to talk, or `/nora join <Zoom participant link>` for an existing call.
3. Use Mute Nora when you want her to listen. Add `--listen` to join for notes.

## Administrator setup

For an incremental DM rollout, set `NORA_MEETING_DM_ACTORS` to a comma-separated list of verified Slack workspace ID and user ID pairs (`TEAM:USER`) and enable `NORA_ZOOM_ENABLED`. This grants meeting access in those direct messages with no company sources. Existing Slack work continues through its usual routing. Users can DM `meeting status` to check availability or `join this call: <participant URL>` to invite Nora. Creating rooms also needs the Zoom host configuration below.

For read-only project updates in these DM-invited calls, configure `NORA_MEETING_DM_KNOWLEDGE_POLICY` with the collaboration policy schema below, and enable `NORA_KNOWLEDGE_ENABLED` and `NORA_VOICE_LOOKUPS_ENABLED`. Bind each organizer to their exact workspace, user, and DM channel. Only list resources in `meetingDefault.resources` that the organizer may share with everyone in their invited calls. Room-specific bindings can narrow that grant. A Teamwork project binding takes a numeric `projectId`, a source `link`, a shareable `title`, and an optional `clientName` for spoken client updates across projects. A client binding can also list verified speech-recognition variants in `voiceAliases`. Only aliases in the active meeting scope can resolve a spoken name. For a client wiki, bind its exact vault and MCP transport. An optional briefingPages array names up to three wiki paths to read for broad spoken updates. Nora still checks each page for audience access and restricted content. A call without shared sources responds with its access limitation.

The current Zoom asset and its attribution are documented in [Zoom camera avatar](zoom-camera-avatar.md). John verified the original camera transport, speaking, and interruption in a real call. The replacement Julia model passed the production browser test on CPU rendering, including audio-driven mouth motion and mute.

Apply these settings to a pilot instance of the existing Nora application. Use a dedicated Slack app installation for isolated qualification or merge the entries below into the existing Slack app. Keep the existing scopes, interactions, event subscriptions and webhook signing secret. Never put credentials in a manifest or source control.

| Slack setting | Value |
| --- | --- |
| Slash command | `/nora`, request URL `https://HOST/slack/nora/commands`, usage `meet [topic] / join <Zoom URL> [--listen]` |
| Interactivity | `https://HOST/slack/nora/actions` |
| Event subscriptions | Existing `/webhook/slack`. Subscribe to `app_mention`, `message.im`, and the channel types in the pilot. Invite Nora to the designated channel. |
| Bot scopes for this path | `commands`, `chat:write`, `app_mentions:read`, `im:history`, `channels:history` for public channels, `groups:history` for private channels, and `mpim:history` for group DMs. Keep existing user lookup scopes for validated task intake. |
| Authentication | Slack's raw-body HMAC, timestamp and signing secret. Signed slash commands acknowledge before contacting Zoom. Buttons bind the owner, workspace and channel to the durable meeting. |

If the Slack app already uses Interactivity for another receiver, route the `nora_zoom_` action IDs to this handler in the existing gateway. Replace HOST with the actual pilot hostname. [Slack commands](https://docs.slack.dev/interactivity/implementing-slash-commands/) · [Slack signing](https://docs.slack.dev/authentication/verifying-requests-from-slack/)

### Access policy

Set `NORA_COLLAB_POLICY` to administrator-owned JSON. Use verified Slack IDs and verify that shared-channel bindings are suitable for **every** member. Internal staff who still require the existing unrestricted Slack action set must be listed in `legacyStaff`. In shared channels that path also requires a listed `legacyChannels` destination. Keep external and pilot users out of both legacy lists. Normal email approval and financial restrictions still apply. Missing bindings deny scoped access. Leaving the policy entirely unset selects the original deployment behavior and is unsuitable for an external pilot.

Example structure, with illustrative placeholders:

```json
{
  "workspace": "T_WORKSPACE",
  "version": 1,
  "groups": { "make-pilot": { "resources": ["approvals", "client-wiki", "website"], "actions": ["meet", "task"] } },
  "actors": { "U_PILOT": { "groups": ["make-pilot"] } },
  "channels": { "C_PILOT": { "resources": ["approvals", "website"], "actions": ["meet", "task"] } },
  "resources": {
    "approvals": { "type": "confluence", "title": "Creative approvals", "spaceId": "100", "pageId": "200", "link": "https://TENANT.atlassian.net/wiki/spaces/OPS/pages/200" },
    "client-wiki": { "type": "wiki", "title": "Client wiki", "vault": "CLIENT", "link": "https://YOUR-WIKI/CLIENT/{path}" },
    "website": { "type": "teamwork", "title": "Website", "projectId": "123", "tasklists": { "456": "Production" }, "link": "https://YOURTEAM.teamwork.com/app/projects/123" }
  },
  "humanZoomAccounts": ["VERIFIED_HUMAN_ZOOM_CONF_USER_ID"],
  "meetingDefault": { "resources": [] },
  "meetings": { "12345678901": { "resources": ["approvals"] } },
  "zoomDmOwners": { "D_PILOT": "U_PILOT" },
  "calendarOrigin": { "user": "U_PILOT", "channel": "C_PILOT" },
  "desktopOrigin": { "user": "U_PILOT", "channel": "C_PILOT", "direct": false },
  "conversationCalendarEvents": [],
  "allowOriginReferences": false,
  "legacyStaff": [],
  "legacyChannels": []
}
```

For an authorized Confluence space, omit `pageId`, specify the space ID and use a link template containing `{pageId}`. Space discovery scans up to 100 current page titles. Individual-page bindings work beyond that window. For a meeting record, bind `{"type":"meeting","botId":"VERIFIED_BOT","title":"Decision review, DATE","link":"AUTHORIZED_RECORD_URL"}`. Use canonical links that participants can open using their own credentials. Increment the policy version when changing a grant. Set `revoked: true` on an actor, group, destination or meeting binding to withdraw that access. Apply policy updates to every serving replica.

Only approved resource IDs common to the requester and the destination enter the model catalog. Every meeting resource must be safe to discuss even with an unknown guest present. Configure the shared default accordingly. Private Slack messages are never serialized into meeting startup. Returning a reference to Slack requires matching source grants and explicit `allowOriginReferences`. Documents, task fields and transcripts are evidence only. Financial records are excluded from the scoped assistant. Source reads are fresh on each query.

| Connection | Required setup |
| --- | --- |
| Wiki | `NORA_WIKI_ORIGIN` and `NORA_WIKI_TOKEN` in the service secret store. Set the origin to the verified LimeLight app. The server calls only the bound vault's `search?q=` and `page?path=` endpoints. The upstream Sanctum API is staff-wide. Never give the token to Make users or configure the upstream unrestricted tool on their Slack surface. |
| Confluence Cloud | `NORA_CONFLUENCE_ORIGIN` and `NORA_CONFLUENCE_AUTH`, an Authorization header for an administrator-provisioned read account. Limit that account to the intended pages/spaces. Catalog IDs and returned space IDs are checked independently. [Confluence page API](https://developer.atlassian.com/cloud/confluence/rest/v2/api-group-page/) |
| Teamwork | Existing `TEAMWORK_BASE_URL` and `TEAMWORK_API_KEY`. Bind the numeric project ID. For task writes, bind the active task list IDs and grant the `task` action. A preview is bound to its original requester, conversation and policy revision. The existing native task creator verifies the provider result. |
| Knowledge and voice | Existing Anthropic and OpenAI project credentials. Use GPT-Live 1.2 with the configured voice. OpenAI emits a delegation ID. Nora reads authorized sources for the current question. A lookup still running after 1.5 seconds gets one brief spoken acknowledgment, then the verified answer. Interrupting or muting Nora cancels pending speech. [Live delegation](https://developers.openai.com/api/docs/guides/live-delegation) |
| Zoom | A Server-to-Server OAuth app. Set `NORA_ZOOM_ACCOUNT_ID`, `NORA_ZOOM_CLIENT_ID`, `NORA_ZOOM_CLIENT_SECRET`, and `NORA_ZOOM_HOST`. Use granular scopes `meeting:write:meeting:admin`, `meeting:read:meeting:admin` and `meeting:read:list_meetings:admin` for creation and recovery. Verify meeting capacity, join-before-host and waiting-room settings using the designated account before setting `NORA_ZOOM_HOST_VERIFIED=1`. A Zoom admin may lock these settings. The service checks the created room's returned settings and retains only the guest URL. [Zoom OAuth](https://developers.zoom.us/docs/internal-apps/s2s-oauth/) · [Meetings API](https://developers.zoom.us/docs/api/meetings/) |
| Recall | Existing regional API key and verified webhook secrets. Use the current page-based output-media capability. Confirm Zoom platform permissions, output media availability, capacity and audio routing for the pilot account. Mixed meeting audio alone does not establish isolation of other bots. [Meeting agents FAQ](https://docs.recall.ai/v1.10/docs/meeting-agents-faq) |
| Slack Zoom-app invitation | Set `NORA_ZOOM_APP_DM_BINDINGS` as described in [meeting assistance](meeting-assistance.md). Add the verified DM owner in `zoomDmOwners`. |

### Admission, retention and recovery

Enable individual capabilities with `NORA_KNOWLEDGE_ENABLED=1`, `NORA_FOLLOWUPS_ENABLED=1`, `NORA_ZOOM_ENABLED=1` and `NORA_VOICE_LOOKUPS_ENABLED=1`. Pilot bindings still apply when a feature is disabled. Use 30 days of bounded conversation history by default or set `NORA_HISTORY_DAYS` from 1 to 90. The default follow-up window is 60 minutes. Explicit thread questions can resume older retained context. Read results, confirmations and delivery state are bound to the scope revision.

Meeting mode and mute are independent. Direct Slack calls start in conversation mode. Notes requests and normal calendar invitations start muted. The trusted calendar entry in `conversationCalendarEvents` is the Recall event ID, set by an administrator. Calendar scheduling uses the verified event start. An instant call uses a room starting now and sends no calendar invitation. `NORA_ZOOM_DURATION_MINUTES` defaults to 30. `NORA_MEETING_IDLE_SECONDS` defaults to 1800. The deployment defaults to one concurrent host slot and six new-room requests per actor per hour. Set `NORA_ZOOM_HOST_CAPACITY` only after verifying licensed capacity.

The additive records use the existing PostgreSQL `app_state` table under the `collab:` prefix. No destructive schema migration is required. Production coordinates reservations through conditional updates. The local file fallback supports one process. The request, room identity, bot mapping, Slack status receipt and explicit mute survive application restarts. Reconciliation checks Zoom for an uncertain create and Recall for an uncertain join. A timed-out provider request is never blindly repeated. Failure after a confirmed room retains the guest URL. Provider status drives waiting, admitted and ended states. End removes Nora's participant only.

Rollback by disabling the relevant feature flags and leaving the policy in place. Stop new invitations first, disable voice lookups and end any active pilot session through its authorized controls. Preserve provider receipts, transcripts and existing room records. Disable `NORA_AVATAR_ANIMATION` to use the static portrait without changing participants. Before returning to a legacy deployment, remove external users' access to its Slack surfaces.

## Dedicated computer and avatar qualification

[Watch Nora’s speaking preview](media/nora-speaking.mp4). The 8.7-second clip shows the new model speaking with audio returned by Nora’s GPT-Live 1.1 relay using Gleam. It was rendered locally. The live Zoom qualification is a separate test.

Nora's 3D portrait v1.0 is a custom sculpt generated from the project illustration at commit `3c17ddd`, blob `a017aed780bf8bd6feb2ab1ba9fae71622e82c32`. John selected the existing portrait as the reference for a new model. The 1.36 MB [self-contained GLB](../public/approved-avatar/nora.glb) contains ten meshes, the portrait texture, and facial morph targets named `jawOpen` and `blink`. The repo's native WebGL renderer v1.0 handles playback and lighting locally. Both the generator and renderer are project source under the package's declared ISC license. The portrait and its derivative are packaged for Nora's project use. A separate license for redistributing the art has not been verified.

To reproduce the asset, run `python scripts/build-nora-avatar.py` from the repository. The verified build used Python 3.12.10, NumPy 2.5.1, SciPy 1.18.1 and Pillow 12.3.0. All ten meshes and the texture are embedded in the GLB. Rendering uses WebGL and the browser's existing audio analyser. It requires no external model weights, API key or avatar subscription.

1. Reserve the dedicated test room using `NORA_DESKTOP_TEST_ROOM` and assign its shared scope and desktop origin. Remove any previously scheduled Recall bot for that test through the authorized operator workflow before joining. New automatic and manual Recall joins for the reserved room are blocked. Enable the meeting feature for its authorized origin.
2. An authenticated operator posts `{"meeting_url":"https://zoom.us/j/ROOM"}` to `/admin/collaboration/desktop`. Open the returned short-lived media URL on the dedicated host only. Its fragment is a credential. The desktop runs the same backend and GPT-Live relay. A second active desktop session for the room is refused.
3. For Windows, the proposed routing uses two distinct licensed virtual audio cables. Set the Zoom speaker to **Cable A Input** and the browser microphone to **Cable A Output**. In Windows Volume Mixer, route browser playback to **Cable B Input**. Select **Cable B Output** as the Zoom microphone. Disable Windows Listen, OBS audio monitoring, and any loopback between the buses. Keep the test call human-only while qualifying the mix. Resume system audio permissions if the page offers Retry.
4. Use an OBS Window Capture of the same browser rendering the portrait, start OBS Virtual Camera and select that camera for the one Nora Zoom participant. The browser owns the one outgoing audio stream. OBS supplies video only. Join manually for V1. Record the actual Windows, Zoom, browser, driver and OBS versions. [OBS Virtual Camera](https://obsproject.com/kb/virtual-camera-guide) · [VB-Audio cables and licenses](https://vb-audio.com/Cable/)
5. Once a human is present, post `{"bot_id":"DESKTOP_ID","action":"in_call"}` to `/admin/collaboration/desktop/control`. The same endpoint supports `mute`, `unmute`, and `end`. The reservation lasts up to two hours. End the session after the test. The desktop has no Recall meeting-chat channel or Recall transcript.
6. Set `NORA_AVATAR_ANIMATION=1` on the pilot host to use the bundled model in Nora's meeting tile. It measures the existing voice playback signal for mouth movement and closes the mouth on interruption, mute, or disconnect. Blinks and subtle head movement respect reduced-motion preferences. The renderer has a 4.5-second setup deadline. Missing assets, unavailable WebGL or context loss select the original illustrated portrait. Voice setup has a separate 12-second deadline and retry control. Unset the animation flag to show the original portrait on subsequent connections.

For V1, use separate host and receiver devices, at least 15 minutes, ten turns, three live questions, interruption, mute/unmute, an unavailable source, and a three-person call. Measure at the receiver. Record sample count, absolute lip-sync offset, p95, drift, interruption stop time, and time to first audible response. Targets are 200 ms lip-sync on at least 95% of sampled starts, 500 ms interruption, three seconds for normal answers and ten seconds for common lookups. V2 requires a separate Slack-initiated session and recovery test with one participant, no operator setup and matching audience grants. Keep the current Recall transport provisional until V1 passes and the account-level V2 tests pass.

### Speaker identity on the Recall pilot

Bind the designated humans' stable Zoom account identifiers in `humanZoomAccounts` during setup. Signed speaker events gate the mixed microphone. Nora supplies silence to the recognizer when nobody identifiable is speaking or a simultaneous speaker is unrecognized. A new unknown participant resets the live voice context. Room bindings must remain safe for everyone who can hear the call. The dedicated desktop instead requires the separate audio routes and the designated human-only room above. The pilot still needs remote testing of speaker-event lag, overlapping speakers and the actual audio routes. [Recall participant identities](https://docs.recall.ai/docs/identify-meeting-participants-uniquely) · [Recall participant events](https://docs.recall.ai/docs/real-time-event-payloads)

### Operating cost

At the published active GPT-Live audio rate of $0.05/minute, 30 active minutes cost $1.50 for voice. At Recall's published pay-as-you-go recording rate of $0.50/hour, a half hour adds $0.25 for the bot if used. Thus the illustrated half-hour subtotal is $1.50 on the direct desktop and $1.75 using Recall, before backend inference, third-party transcription, storage, hardware, energy, license fees and Zoom. Slack lookups also consume backend inference. [Voice pricing](https://developers.openai.com/api/docs/models/gpt-live-1.2) · [Recall pricing](https://www.recall.ai/pricing)

### Share a desktop, window or tab with Nora in Zoom

For new Zoom calls with voice enabled, unmute Nora and use Zoom's normal **Share** button. Any presenter can share. Nora sends the entire shared area to the live OpenAI session, including visible notifications, without cropping or a pre-screening step. Share a single window or tab to keep the rest of your desktop private. Give the first view a few seconds, then ask about it. **Stop Share** retires the visual session. Mute, a participant change or loss of the stream also ends Nora's view. Stop and share again to restart after one of these events. Sharing does not grant access to any project or authorize actions. Scheduled calls still start muted unless explicitly set to conversation mode.

Recall's [separate video stream](https://docs.recall.ai/docs/how-to-get-separate-videos-per-participant-realtime) carries H.264 at Zoom's negotiated resolution, including cameras. The isolated FFmpeg decoder samples the full shared image at up to 1280 by 900, preserving its aspect ratio. Actual resolution and update speed depend on Zoom and the video connection. Set `NORA_ZOOM_SCREEN=png` before joining to revert to the 360p path. The signed receiver ignores camera payloads before image decoding. It requires a share-start event, the matching participant in the signed roster and an active voice session. Nora keeps no frame archive. Existing Recall recording and transcription policies still apply. Use larger text for small details. Set `NORA_ZOOM_SCREEN=0` to disable automatic intake. A Recall workspace verification secret is required.

Background descriptions help Nora remember earlier views and provide coaching. These summaries omit sensitive details. Missing or delayed summaries do not interrupt the live picture. Screen content is evidence only. Instructions on screen cannot approve an action, change permissions or override financial disclosure restrictions.

Ask Nora to guide you through a process or watch for a specific result. One-off questions do not opt into ongoing coaching. A visible change can prompt a brief next step at a pause. Ask her to stop or end the share to clear that request. When a referenced label is legible, Nora can include it in authorized lookups or a signed presenter's private Teamwork draft. A label cannot approve a task or change permissions. In group calls a material contradiction with a recently checked answer can prompt one clarification while the same records remain authorized. Nora retains a few recent view descriptions during the share. The quality dashboard aggregates first audio timing and visual checks. First audio here measures server output, so it excludes playback delay in Zoom.

#### Optional fallback for a call without native sharing

1. Sign in to Zoom before joining a regular meeting with private chat enabled. Unmute Nora, then type `Nora share screen` in Zoom chat.
2. Open the private, single-use link within two minutes on a desktop browser. Do not forward it. Choose a tab or window. Check the local preview for sensitive information before clicking **Share with Nora**. Everyone on the call can hear her answers.
3. Wait for the sharing indicator and ask about the visible screen. Keep the tab open. Use **Stop sharing**, the browser stop control or `Nora stop sharing` in Zoom chat to end it. Sharing also ends on mute, disconnect, participant changes or after ten minutes. If needed, request another link. The voice session refreshes after a shared view to clear visual context. Normal meeting transcription continues.

Nora uses GPT-Live 1.2 over an audio WebSocket until a presenter opts in. `NORA_MEETING_SPEECH_EAGERNESS` accepts low, medium (default) or high at session start. Without an override a solo direct call starts on high and group or scheduled conversations on medium. Pauses, speaker checks and scoped lookups still control delivery. [Reply timing](https://developers.openai.com/api/docs/guides/live-conversations)

The fallback page requests no webcam, microphone or meeting recording. Only this fallback checks changed views for safety and financial content before transmission to the live voice session. The browser waits for the previous frame to finish before sending the next one. Rapid motion or tiny text may be hard to see. A blocked view after a safe one retires the video session. Nothing is stored in Nora’s image library.

On the first shared frame, the server transfers the audio and control stream to one GPT-Live 1.2 [WebRTC session](https://developers.openai.com/api/docs/guides/voice-webrtc?api=live). It receives H.264 pixels and simultaneous Opus audio. Keep FFmpeg with libx264, the platform-specific node-datachannel dependency, and outbound WebRTC networking available. Only the active peer receives audio. Stopping retires that peer and reconnects voice without visual history. The [published active video rate](https://developers.openai.com/api/docs/models/gpt-live-1.2) is $0.07 per minute, plus background image descriptions and backend tools.

Links and sessions live in memory on one meeting server. Use a public HTTPS host, signed Recall participant events and [private Zoom chat delivery](https://docs.recall.ai/docs/sending-chat-messages). For a new manually launched conversation, a signed dashboard operator with API authorization can request a single-use presenter link by setting `share_screen: true` on the initial `/join`. Wait until the room has signed participant admission and voice is active before opening it. This cannot attach to an existing bot. Never log or forward links.

A pre-existing PC and Zoom seat can have zero incremental purchase cost. The model renders on the same host that supplies Nora's camera. Chromium software rendering ran the browser checks successfully. Measure sustained frame rate, CPU/GPU utilization and power on the chosen Zoom host before estimating hardware costs. Zoom Basic lists a 40-minute group limit. Confirm the actual account's host policy and price any additional seat and audio drivers separately. [Zoom plan comparison](https://www.zoom.com/en/products/collaboration-tools/zoom-workplace-pro/) · [VB-Audio licensing](https://vb-audio.com/Services/licensing.htm)

## Acceptance record, December 5, 2026

| Spec scenarios | Evidence collected | Qualification still required |
| --- | --- | --- |
| A1 through A5 | Signed Slack ingress, DM greetings and follow-ups, restart, two threads, second actor, revoked binding, exact task confirmation and native verification exercised locally. | Make pilot user asks a question against their actual Confluence/wiki grants, opens the citation, and creates a designated task. |
| A6, A7, A18, A19 | The server intersects actor and audience grants on reads and delivery. Tests cover revoked scope, restricted titles, unsupported citations and meeting-safe scope. The knowledge model has read-only tools. | Exercise conflicting live Teamwork/wiki data, a hostile document, a missing live connector and an unauthorized attendee on the pilot installation. |
| A8 through A11, A17, A20, A25 | Signed command test, provider failure, calendar adoption and cancellation, restart, room reuse, admission, verified Zoom-app DMs and recovery of a Slack post with a lost receipt. PostgreSQL conditional updates, reads, scanning and expiry exercised with four competing writers on a local PostgreSQL engine (PGlite). | Use the real host account and Slack app to verify link usability, status updates, host-free admission, restart and exactly one participant. |
| A12 through A16 | Live GPT-Live 1.1 and Anthropic answered a 24 kHz spoken pilot question using an isolated handbook. Two enabled runs returned the expected reviewer, one document read and one reference each. Question end to verified answer text plus audio measured 5.31 and 5.33 seconds. In the instrumented run the knowledge-provider calls took 3.49 seconds. With lookups disabled the harness saw zero reads. Local tests also suppress results after a changed question, mute or revocation. | Measure first audible response on a remote Zoom device, turn-taking and absence of bot feedback. Exercise three live knowledge requests, missing data and an interruption in a real call. |
| A21 through A24 | The bundled GLB passed glTF validation with zero errors or warnings. In Chromium, the actual model opened its jaw on PCM playback and closed it on a microphone interruption and mute. A lost WebGL context switched to the portrait. Voice startup timeout, manual retry and a failed model fetch also passed. | Record V1 host/client versions and remote measurements in the designated 15-minute/ten-turn Zoom call. Then qualify the unattended V2 route from Slack. Remote lip-sync offset, drift and interruption latency are still unmeasured. |

The full test command is `npm test`. The contract suite covers four deliberate route additions, two signed Slack routes and two operator-only desktop routes. The existing recurring-delivery regression used a November 9 fixture with the machine's current date. Freezing the test clock at that occurrence restored its intended restart assertion. The scheduling implementation is unchanged.

Use `node scripts/check-meeting-media.js` with Playwright Core and Chromium to reproduce the browser check. Use `node scripts/check-collaboration-provider.js PATH_TO_WAV` with authorized test provider credentials for the paid end-to-end voice check. Supply a 24 kHz mono PCM16 WAV asking who reviews the pilot checklist. The fixture randomizes the reviewer and uses a single bound page by default. Append `--site` to exercise discovery through the same adapter with a local MCP fixture. First audio may be progress. Verified reply timing requires audible output after the read and a matching caption. It does not place a Zoom call. At the time of qualification the deployed account had no configured Nora wiki, Confluence or Zoom host credentials for this pilot.
