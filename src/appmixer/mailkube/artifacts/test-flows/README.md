# Mailkube connector E2E test flows

| Flow | Components |
|------|------------|
| `test-flow-mailkube-scheduled-email.json` | Get API Key, Send Email (scheduled 14 days ahead, in a new batch), Get Scheduled Email, Update Scheduled Email (to 15 days), Find Scheduled Emails (by status, batch and send time, `first`), and Cancel Scheduled Email in the cleanup lane |
| `test-flow-mailkube-batch.json` | Get API Key, Send Email twice in one batch, Make API Call (`GET /scheduled-emails` with the `batch_id` query parameter; the Assert checks that the batch holds 2 emails, so the parameter reached the API), Update Scheduled Email Batch (2 rescheduled), and Cancel Scheduled Email Batch in the cleanup lane |

Together they cover all nine components. Attachments are covered by the unit and integration tests in `artifacts/test/`; the flows only schedule and cancel.

## Mailkube account requirements

Nothing in the flows is bound to a tenant ID. The API key decides everything else:

- Its organization's plan must include scheduled sending (Launch or above). On the Free plan Send Email fails with `scheduling_not_included`.
- Its sending domain must be verified, and the key must have no source-IP allowlist, or one that allows the Appmixer instance.
- The flows read the domain with Get API Key and send from and to `e2e@<that domain>`, so no address needs to be configured.

## What a run charges

Mailkube counts a scheduled send against the quota when it is scheduled. A run of both flows charges 3 recipients: 1 for the scheduled-email flow and 2 for the batch flow. A passing run delivers nothing, because every email is canceled in the cleanup lane.

## Leftovers

A run that stops before its cleanup lane leaves its emails scheduled, 14 to 16 days ahead. Each run puts its emails in a batch named `e2e-<timestamp>` (the Batch ID in the Send Email output). Cancel them with Cancel Scheduled Email Batch and that Batch ID, or list the open ones with Find Scheduled Emails filtered by status `scheduled`.
