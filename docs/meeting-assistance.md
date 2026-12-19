# Meeting preparation and draft notes

### Automated call checks

Include `"evaluation":"test"` in the API-key-authenticated `POST /join` body for automated calls.
This marks only the newly created bot. Names, topics and spoken instructions never classify calls.
The quality report counts test joins, lookups and sessions separately and excludes them from staff
reviews and learning examples. Test markers expire after 48 hours to cover the rolling 24-hour window.
The flag neither changes meeting access nor disables transcription.

### Zoom transcripts

Voice-enabled joins request [separate speaker transcription from Recall](https://docs.recall.ai/docs/meeting-agents-include-meeting-agents-in-recordings).
Recall transcribes the outgoing voice alongside the other participants. Its reserved
participant ID 2147483647 identifies Nora on both live and recovered transcripts.
Nora stores her words as labeled text in the same meeting record. They cannot
initiate tasks or serve as evidence of human commitments. Direct conversations
disable mixed MP4 recording. No additional audio file or second transcription pass is needed.
This setting takes effect when a new Recall bot is created.

## Zoom app invitations in Slack DMs

An administrator can enable auto-join for an individual DM by setting
`NORA_ZOOM_APP_DM_BINDINGS` to a comma-separated list of
`workspace_id:zoom_app_id:zoom_bot_id:dm_channel_id` entries. Verify the app installation and
the authorized human's DM with Nora in Slack before adding its entry. Remove the entry to
revoke future auto-joins. An empty setting disables app-triggered joins.
Nora verifies the Slack signature and accepts participant links under `https://*.zoom.us/j/`
or `https://zoom.us/j/`. Only the participant passcode is forwarded to the meeting service.

## Preparation and notes

The **Shared screen** section of the dashboard meeting notes records timestamped excerpts and visual changes while Nora can see a share. It uses the background description of the visible frame. Rapid changes and small text can be missed. Private, identifying and financial details are excluded from the requested transcription. The timeline stores text only, with a limit of 240 entries per meeting and an indicator when the limit is reached. Deleting the meeting transcript deletes these entries.

Screen text stays separate from spoken evidence, proposed tasks, prior meeting preparation and the transcript tool. A displayed statement does not establish a decision or a commitment.

Completed transcripts enter the existing semantic index. In the configured workspace, Slack DMs, group DMs, channels and Zoom calls can retrieve human speech and timestamped shared screen observations without linking accounts or proving attendance. Anyone who can hear the call or read the destination, including a guest, can receive those answers. Use Nora in internal conversations only. Nora's replies and bot speech are excluded as independent evidence. The index stores vectors and offsets. At lookup the original record is read again and its revision and deletion status are checked before answering. Screen observations are available for meeting history questions, never copied into shared client briefs. There is no reconstruction of screens from older calls without saved observations.

The server checks invited calendar meetings every 30 seconds. When a meeting is within 15 minutes,
one bounded background job gathers context and asks Claude to prepare a brief. This is separate
from the hourly task routine. A busy Slack interaction can defer or interrupt preparation.

Normal invite titles, attendees and company email domains provide search terms. Teamwork project
and company names are ranked together with meeting topics, so a website status meeting can select
the website project instead of every project for that account. Ambiguous matches are reported as
gaps. Previous calendar-series meetings require the same attendee set and a 45-day recency window.
Historical Recall calendar records can supply previous transcripts from before this feature.

Sources are bounded: up to three project searches, three projects, two Slack channels with 40 recent
messages each, and two previous meetings. Slack reads use Nora's bot and require channel access.
Internal Slack context is omitted for external or unknown attendee audiences. Financial details
are filtered before preparation and the resulting brief is checked again before voice injection.
No general web research or cross-account inbox search runs.

Legacy meetings receive the completed brief as startup history or a quiet `session.thinking.append`
during the call. Routine calendar invitations start muted. Unmuted follow-ups can continue naturally.
For the scoped pilot, Slack conversation calls start with voice on and the server retrieves current
evidence from the workspace knowledge catalog. This grants no authority to change records. Financial controls, external email approval and service credentials remain separate. [Pilot setup and qualification](live-collaboration.md)
and [GPT-Live session context](https://developers.openai.com/api/docs/guides/live-conversations).

In a transcribed meeting, unmuting starts voice with finalized remarks from the current
recording. Nora can answer a first question about an earlier decision while the meeting
is still running. Long discussions use bounded excerpts that favor decisions and recent
remarks. A new participant starts a new audience window. Financial details and utterances
outside the room's speaker permissions are excluded. Calls configured without transcription
do not have this history.

A manual join starts without waiting for preparation. If its meeting URL matches an invited
calendar event near that time, the server can recover the title and attendees. Otherwise only
the supplied join-request context is available, and private-source preloading is skipped.

After the durable transcript is marked ended, Claude drafts a summary, decisions, proposed todos,
open questions and risks. Large transcripts are processed in segments followed by reconciliation
of later corrections. Extracted items require a quote that matches the referenced transcript line.
Owners and due-date text absent from that quote remain unconfirmed. Nothing creates a Teamwork
task or posts a Slack message from these notes.

## Spoken Teamwork requests in Zoom

Sign in to the team's Zoom account and say **“Make that a Teamwork task.”** When the Zoom
directory is connected, Nora matches your active Zoom account's work email to verified
Slack and Teamwork staff records, including on your first call. Turn Nora's voice on for
microphone approval. If Nora cannot match your account, you can still type
`Nora link my Slack` in Zoom chat and DM Nora the private code once.

For automatic matching, an administrator configures the Zoom Server-to-Server OAuth account
ID, client ID and client secret in `NORA_ZOOM_ACCOUNT_ID`, `NORA_ZOOM_CLIENT_ID` and
`NORA_ZOOM_CLIENT_SECRET`. Grant `user:read:user:admin` for the Zoom Get a user endpoint.
Meeting host settings are optional for this lookup. Nora uses the stable account ID from the
signed Zoom participant event. Display names and calendar email guesses cannot authorize work.
Automatic task verification is scoped to Teamwork requests and rechecked before creation.

For a one-command personal task, state one complete instruction immediately beforehand.
For example, “The task is draft the kickoff checklist. Project is Studio sandbox. List is
Planning. Assign it to me. Start today, due tomorrow, estimate 30 minutes.” Use the actual
project and list names. When both live speech sources identify the request and the destination
checks pass, Nora queues the task and sends the details privately in Zoom.

For freeform discussion, another assignee, or uncertain speaker timing, Nora sends the requester
a private preview. Supply missing information with **“Nora, task details …”** and approve the
exact preview by speaking the six digits as instructed, or by sending that phrase in Zoom chat.
Only the same participant can approve. “Nora, cancel that task” withdraws the latest pending
request in that meeting. A draft expires after five minutes.

The worker waits for Recall to report the call done. It checks the account link, active staff
identity, scoped task grants, Teamwork project write permission, project-visible task list and
assignee again, then uses the verified Teamwork task creator. The receipt goes to the requester's
Nora DM. An uncertain write is held for review. Historical transcripts, meeting notes, mixed
audio alone, and display names cannot authorize a task. Private task lists are unsupported.

Open the meeting in the existing transcript UI to review the brief and notes. The existing
`GET /transcripts/:botId` includes `meeting`, `preparation` and `notes`; Nora's Slack transcript
reader also receives the notes. Transcript edits invalidate stale notes. Deletion removes the
stored meeting content and leaves only an ID tombstone against webhook replay.

Each stage retries at most three times with a delay. Failed preparation/notes appear in the UI;
runtime diagnostics are under `meeting_assistance` in `/runtime/performance`. State is persisted
per meeting in Postgres, with an atomic JSON-file fallback for local development. Restart loads
the latest 300 records and the calendar refresh recovers upcoming meetings.

Verification: `npm test` covers timing, repeat delivery, restarts, changed invitations, cancellations,
transcript edits, evidence validation, foreground preemption, long-meeting reconciliation and voice
context delivery. `railway run node scripts/check-meeting-assistance.js "CCKC Web Status"` is an
optional read-only live smoke test using one real upcoming invite and synthetic transcript lines.
It does not join meetings, save results, send messages or change Teamwork.
