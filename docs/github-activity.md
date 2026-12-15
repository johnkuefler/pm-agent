# GitHub activity

The internal context job maintains an organization inventory and indexes one bounded activity sample per repository in semantic_context. Existing client briefs and general Slack conversation memory receive no new repository grant. The PM feed stays separate and is visible only in a verified sponsor DM while the PM enrollment and report are fresh.

## Operator setup

Use a private GitHub App owned by the organization. Grant read-only Metadata, Actions, Deployments, Issues and Pull requests. Add Contents read only if approved for branch history and releases. Subscribe to repository, pull_request, pull_request_review, issues, workflow_run and deployment_status. With Contents add push and release. Configure the webhook at /webhook/agency-github with JSON and a random secret. Signed notifications request a fresh read on the next context tick. Neither events nor their contents authorize reads.

Set NORA_GITHUB_APP as secret JSON containing org (login), owner (numeric organization ID), app (numeric app ID), secret (webhook secret), pem (private key) and contents (boolean). Never use a person's token. Install the app in the matching organization. Only repositories returned by the read-only installation are inventoried.

Set NORA_GITHUB_POLICY to JSON containing owner, team (Slack workspace), users (map of approved Slack IDs to verified GitHub login, numeric id and repos), channels (approved private channel IDs), and zoom (boolean). Set repos to an array of numeric repository IDs. Reserve the string "all" for verified organization owners. Leave channels empty and zoom false for DM-only access. Keep the policy in Railway and redeploy on changes. Bootstrap records require matching operator GitHub ID and an explicit until timestamp in milliseconds. They are DM-only, expire within two hours and are disabled once an app is configured.

Set staffDms to true to allow verified LimeLight staff to read the organization's activity in one-to-one Slack DMs. Nora matches the active full Slack member to the current Teamwork employee roster before lookup and again before delivery. This grant does not require a personal GitHub account. A temporary operator import is eligible only with the matching numeric bootstrapOwner and an unexpired until timestamp.

Nora checks the repository identity before retrieval and again before delivery. Shared destinations require individual GitHub bindings and live repository permissions for every listener. Channels also require explicit approval and must be private and unshared. Zoom requires the original private invitation and verified signed participant identities linked to staff from admission. Guests or unknown listeners block disclosure. No GitHub chat links in meetings. A linked account never gives an audience private PM access.

## Operations

Check GitHub activity refresh counts and Semantic context refresh in the worker logs. The hourly reconciliation prioritizes notified repos and continues in bounded batches. Directory and record freshness is limited to two hours. Expired snapshots are removed by the existing collaboration cleanup and unused embeddings by semantic sync. Disable access by removing grants or suspending the installation.

Each sample covers up to five commits on each of five recent branches, ten updated PRs with their last three reviews, six issues, five releases, six deployments and six workflow runs. Headings can contain sensitive information and are treated as untrusted. No source files, diffs, logs, message bodies or comments are fetched for search. A merge or passing build alone cannot establish deployment. No result is proof of exhaustive history.
