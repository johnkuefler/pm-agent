# Software renewal reviews

Nora can update the annual cost of one active subscription at a time. This feature is off until an operator sets `NORA_SOFTWARE_RENEWALS`. The feature does not manage actual subscriptions, payment cards, or Teamwork reminders.

## Activation

1. Enable the Google Sheets API in the project for Nora's existing Google OAuth client. Check that the connected account is Nora's agency account and has editor access to the workbook.
2. Authorize this specific workbook for the same OAuth app and account using [Google's per-file Drive access](https://developers.google.com/workspace/drive/api/guides/api-specific-auth). Use Google Picker or an existing Drive integration that opens the file with that app. Ordinary sharing alone may leave the app unable to see the file. The Slack handler does not initiate OAuth or include a picker. Do not expand the Calendar grant to all Drive files.
3. Verify that Slack interactivity targets the existing signed endpoint `/slack/nora/actions`. Invite Nora to the intended channel before tagging her. Confirm the approved editors are also authorized financial recipients in Nora.
4. Set the following JSON with the verified IDs. The numeric sheet ID is the tab's gid. Use only the intended workspace, channel, and individual editor IDs.

```json
{
  "team": "T_WORKSPACE",
  "channel": "C_CHANNEL",
  "editors": ["U_EDITOR"],
  "id": "WORKBOOK_ID_FROM_DRIVE",
  "sheetId": 123456,
  "tab": "2027 Software"
}
```

5. Test the read path with an approved editor's direct mention such as `@Nora update ExampleApp annual cost to $120`, substituting an actual vendor. Inspect the private preview and let it expire. Only press the confirmation button for an authorized change. Recheck the tab name and ID at each annual rollover. Remove the setting to turn this workflow off.

## Future file grants

Share only the requested file with Nora's account at the minimum required role. While signed in to Google as Nora, run the following from a trusted operator checkout of the linked Railway project, substituting the file URL.

```powershell
railway run --service pm-agent --environment production railway run --service Postgres --environment production node scripts/authorize-drive-file.js 'GOOGLE_FILE_URL'
```

Open the one-time local link privately on that same computer. Confirm the name before selecting the file. The script checks Nora's app access directly against Google and reports the role. Append `--verify-only` to skip the picker. A file grant never adds a Slack editor or changes the workbook or tab selected for renewals. Do not paste sign-in links, passwords or access tokens in Slack.

## Behavior

Nora checks the live headers and finds a unique vendor in column A. She skips monthly or inactive rows, formulas or validation in G, and rows where the annualized formula in H does not match G. For a reduction without a stated price she may offer the lower latest posted amount in R as a candidate. The requester must verify the annual period and confirm privately within ten minutes. Nora never treats a past charge or Slack history as approval.

After confirmation Nora checks the row again, writes only the numeric input in G and rereads the row. Only a verified result earns a reply in the original thread. The public receipt excludes amounts. A timeout triggers a readback without a second write. If verification fails, check the sheet before retrying. The review lock coordinates Nora's editors but cannot prevent simultaneous manual changes in Google Sheets.
