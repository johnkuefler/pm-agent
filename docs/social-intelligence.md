# How Nora helps in a conversation

The existing emotion system owns the 0 to 10 control. `src/runtime/brain/affect/social.js` exposes the turn decision on the same affect layer. The decision helpers in `src/runtime/brain/social/` have no scheduler, independent assistant, voice track or private conversation store. Adjust social judgment there. The Zoom relay uses the live operator setting, the existing appraisal and the human speech clock. Slack uses the existing thread decision call and signed DM preferences.

At 0 the voice stays neutral, optional jokes and emoji are off, and practical help is still available. A higher setting can give a win more energy. It never gives Nora more permissions or more turns. The thread limiter counts up to three recent untagged contributions in 90 seconds. A quiet request in an active thread suppresses optional conversation there for an hour. “No reply needed” closes just that turn. A closing in Zoom can drop an early, queued reply. The next speaker can still ask a question.

## Kindness and initiative

The care policy in `src/runtime/brain/social/care.js` is shared by Slack and Zoom. Patience applies at every temperature. The existing appraisal decides whether one extra detail is worth adding. A direct request for fewer suggestions suppresses it. Listen, celebrate, repair and closing turns never trigger extra assignments. A communication request can get a line someone can use immediately. A private draft is separate from permission to share.

## Private video notes

In a one-to-one Slack DM, ask Nora to make a short video and say who it is for and what they need to hear in the same message. Try “Record a welcome video for our new designers. Let them know it’s okay to ask us to walk through a brief more than once.” An idea or a script request is insufficient. Group conversations and Zoom can help with wording only.

The current turn must be signed and the staff DM verified. The existing deferred worker receives a message reference and digest. It checks the original text and DM binding again before recording and sharing. A changed, deleted, or expired request cannot be fulfilled. The writer sees only that message and has no tools. Spoken words are checked against the script before rendering. A single private Slack attachment returns to the original DM. There is no automatic distribution step.

The clip uses the meeting voice, six audio-driven avatar poses and a seasonal background. No second meeting session is opened. Railpack installs FFmpeg and Lato at runtime. For local rendering use FFmpeg with libx264, libass and WebP support. Slack needs files:write and im:history. Only an actual recording job incurs script and voice usage. Personal notes use a direct-to-camera layout. Tutorials use the same signed request, expression setting, queue, voice, approved avatar and private upload.

## Tutorial videos in Slack

In a new one-to-one DM, ask for an actual video and name the process. Examples include

- "Can you make a video for the new PMs showing how to set up a repeating task in Teamwork?"
- "Make me a quick Loom on how to schedule a Slack message for later."
- "Make a training video about our kickoff process using the Confluence guide."
- "Make a video showing how to prepare a brief. Start with a blank brief. Add the project goals. Bring it to kickoff for review."

Teamwork walkthroughs use the [paired training browser](browser-walkthroughs.md). Nora rehearses in Teamwork, then records the verified steps without saving a task change. The Slack scheduling example uses an animated illustration based on [Slack's desktop scheduling instructions](https://slack.com/help/articles/201457107-Send-schedule-and-draft-messages). It does not send a scheduled message.

Other processes use an animated checklist with two to five narrated steps. Provide the steps as plain text or name a Confluence procedure. For Confluence the requester needs an existing DM resource grant and enabled knowledge retrieval. Nora checks up to three complete pages through the shared knowledge service, requires a supporting passage for each step from one matching page and independently reviews the whole sequence. Deleted, changed, partial, restricted or unverifiable sources block delivery. A page title is sufficient. Links, files and replies in threads cannot start recording. Review the private draft before sharing.

Rendering uses an isolated local canvas process and FFmpeg with no provider credentials. Limits include two concurrent takes, two extra takes total, approximately 100 seconds of audio, 720p at 24 fps and 12 MB per file. Check the encoded streams, frame count, duration and full decode before private upload. The queue stores references and a digest, never the video, narration or Confluence body. Normal completion and errors clean up temporary files. The original request expires after 30 minutes. A restart or uncertain Slack receipt suppresses automatic reposts.

## Slack conversations

Nora posts in the main conversation, even when she used a thread for context. Source thread IDs still protect history, destination checks, and retry handling.

For group DMs, subscribe the bot to `message.mpim` and reinstall with `mpim:history`. This only covers groups Nora belongs to. A verified member can address Nora by name or tag even with no recent activity. A clear untagged follow-up can resume the last Nora exchange within 30 days, with up to two intervening messages. Only fresh signed events are processed. Installing the subscription never replays old questions.

Nora uses her existing judgment and answer model for group requests, including planning, writing and advice. Social cooldowns do not suppress these answers. Optional unaddressed banter still requires recent participation within 30 minutes. The answer uses only the bounded group exchange and the intersection of permitted actor and group resources. Without a group grant Nora can still brainstorm, with no private records. No personal history, file processing, approvals or writes are enabled. Delivery rechecks the conversation and access before posting once in the main group. Group audit records omit inbound and reply text.

## How Nora decides

The existing affect layer owns a shared model assessment in `src/runtime/brain/affect/judgment.js`. It interprets the current request in context, including the difference between sharing a win, asking for help and mentioning a hypothetical outcome. GPT-6 Luna interprets Slack and Zoom by default. It returns validated labels for need, event, context, initiative and workflow. Slack also estimates complexity for model selection. Operators can change compatible assignments and restore the previous selection under Settings, LimeLight Brain. The registry lives in `src/runtime/models.js`. The model has no tools. Its output cannot supply an identity, edit preferences, grant access, execute work or inject free text into the next prompt.

- Slack uses the latest message and up to six bounded turns in the same conversation. It excludes financial and credential text, tool payloads and links from this assessment. In a warm DM, assessment overlaps identity resolution. After 1.6 seconds or a failure the normal assistant takes over with optional help off. Explicit settings, signed requests, timeouts, delivery limits, access checks and task validation remain deterministic.
- Untagged active threads use the existing thread model to judge both relevance and the appropriate response in one pass. Optional participation fails silent. The normal operational path still handles work. Edits cannot authorize it.
- In conversation mode with `NORA_MEETING_APPRAISAL=1`, Zoom uses the same judgment contract in its existing background appraisal, with up to four short-lived issue references. Listening pauses trigger assessment. Only the current caption revision can silence a reply. A new turn cancels outstanding attempts. Two background attempts and one final recheck can assess successive caption revisions. A stable solo caption and a provider request share that last recheck. The session allows eight new turns and eight revision checks per minute, with 100 requests total. The native voice model has delivery guidance from the first packet. Ordinary answers use the existing audio clock. If an earlier caption suggested a closing and the caption changed, the normal 1.08 second pause may extend by up to 950 ms to check the final meaning. The 820 ms question boundary is unchanged. A timely quiet decision can discard buffered audio or stop a just-started response. A late result cannot silence the next turn.
- A confirmed request to prioritize the speaker's own queue can select a read-only DM lookup. The service separately checks the signed actor and filters the records. Due dates and priority determine the order. A clear request about someone else, one item or a change stays in the ordinary work flow.

## Try in a private DM

- “I prefer morning meetings” or “I prefer afternoons”
- “I prefer options” or “I prefer one recommendation”
- “I prefer a warm tone” or “Keep it direct”
- “No more jokes” or “Jokes are fine”
- “Just answer what I ask” or “Be more proactive”
- “My role is project manager”
- “Remember my launch checklist: Review copy, Check links, Verify tracking”
- “Show my preferences” or “Reset my preferences”

Explicit settings belong to the verified Slack user. They are defaults only. A no-humor veto can suppress channel jokes directed at that person. Slack role, checklist, preference and calendar data stay out of Zoom. The voice session honors a request for less humor in that call. A display name cannot retrieve a private profile.

## Evidence and limits

- A request for personal priorities in a signed DM can read up to 100 open Teamwork records. Results must be assigned to the verified person, project visible, nonfinancial and dated. Nora checks membership and staff identity. She makes a recommendation without changing work.
- A single verified DM task write can include one note about a directly linked prerequisite. The check uses the [Teamwork predecessor endpoint](https://apidocs.teamwork.com/docs/teamwork/v1/tasks/get-tasks-id-predecessors-json), checks up to three same-project predecessors, and yields to the task receipt after 1.8 seconds. Missing or inaccessible dependencies are never proof that the schedule is clear.
- A brief can highlight an explicit blocker. Meeting prep can use dated, authorized notes. Eligibility is checked again before delivery. Slack channels do not receive private meeting notes.
- Calendar suggestions rank verified openings within the requested window, favoring the preferred period and a ten-minute gap from known busy time where possible. An explicit earliest request wins. Booking still needs confirmation.
- No extra pings, background sweeps or follow-up promises. Optional advice belongs in the answer to the current request.

## Operations

Check the existing authenticated `/slack/conversations?quality=1` report. The rolling window is 24 hours, up to 250 Slack rows. Counters are diagnostic signals. Repeated corrections and potential over-replies deserve human review. Only eligible samples have model judgments for tone, initiative, recovery and endings. Unknown ratings are not successes. Live voice counters cover turns, pauses, yields and quiet decisions. A separate [conversation review](follow-through.md#zoom-conversation-review) checks eligible spoken exchanges after the call. They cannot establish human satisfaction.

Use `NORA_SOCIAL_ENABLED=0` to disable the new optional decisions while investigating a regression. The independent private delivery guard remains active. Review the unit suites for social-brain, private-delivery, slack-thread-turns and meeting-voice-floor, then run the full suite before release.
