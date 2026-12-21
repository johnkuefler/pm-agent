# Selective Slack participation

Nora considers untagged conversation in internal channels she belongs to. The
Slack app needs signed `message.channels` and `message.groups` events, matching
history and channel read scopes, access to membership and user records, and
`reactions:write` for emoji. DMs, explicit mentions, task follow-ups and active
threads retain their own routing.

## Audience and judgment

The bot checks the workspace, channel, membership and sender before considering
the conversation. It skips Slack Connect, pending shares, guest channels,
archived channels and unverifiable audiences. A private group must meet the
same checks. Nora refreshes membership and confirms the target is still current
before delivery. She drops stale, edited, overlapping and duplicate events.

The emotional layer in `src/runtime/brain/social/participation.js` supplies
judgment for both ordinary channel posts and active exchanges. The channel model
sees the current message, up to eleven preceding turns from the last 30 minutes
of this conversation, reaction counts, recent participation and the global
expression setting. Zero turns off optional participation. The model decides
whether to stay silent, pause, add a heart or celebration, or contribute one
short line. Questions about abilities use the public capability description.
The social model has no action tools, personal memory or linked-page access.

A reaction targets the exact original message. A failed reaction stays quiet.
Text goes to the channel. Occasionally a reviewed GIF replaces the visible text
with an accessible fallback. Financial filtering, execution claim checks and
the existing limits on GIF reuse still apply.

## Volume and evaluation

Each channel has its own durable allowance. Unprompted contributions are at
least two hours apart and limited to two per Chicago day. Invited continuation
requires evidence of recent participation or a reply to Nora's message. The
existing ceilings also limit total contributions to eight per day, with at
least 30 seconds between them and two per exchange within 30 minutes. Reactions
consume the same allowance as text. Evaluations are spaced at least 15 seconds
apart with a daily limit of 80 per channel. Direct requests use separate paths.

The `slack-banter:<channel ID>` marker holds counters and delivery state.
Events are claimed before inference and allowances reserved before sending.
Uncertain sends are never automatically replayed. Check the
`Slack ambient banter` log for individual outcomes.

The quality report separates ambient reactions, replies and silence from work
latency. Only when the work queue is empty can an existing review slot sample
an exchange. It verifies membership again and reads the unchanged Slack message
and receipt in memory. The optional review stores ratings only. Possible missed
warmth and interruptions are signals for review, never triggers for a reply.

To disable ambient participation globally, set the existing
`NORA_PM_TEAM_BANTER_ENABLED=false` switch. To pause one channel, set the
`disabled` field on its marker to true through the authenticated markers API.
Preserve the other fields. Clear the flag to resume.
