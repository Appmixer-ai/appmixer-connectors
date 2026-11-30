# Mailkube connector

This connector calls the [Mailkube](https://mailkube.com) transactional email API at `https://api.mailkube.com/mta/v1` through `context.httpRequest`.

Create an API key in Mailkube under [Domain → Credentials → API](https://app.mailkube.com/domain/credentials#api) and enter it in the connector authentication field. A key belongs to one sending domain and is sent as `Authorization: Bearer <key>`. The connector validates it with `GET /api-keys/me`, which sends nothing, and names the account after the key and its domain. A key with a source-IP allowlist must allow the addresses your workflows run from.

## Components

| Component | Endpoint | Output |
| -- | -- | -- |
| Send Email | `POST /emails` | The email `id` and `message_id`; for a scheduled send also `object`, `status`, `scheduled_at` and `batch_id`. |
| Get Scheduled Email | `GET /scheduled-emails/{id}` | The scheduled email: status, send time, batch, subject, recipient summary, topic and tags. |
| Find Scheduled Emails | `GET /scheduled-emails` | Up to 10 scheduled, canceled or failed emails, latest scheduled time first, filtered by status, batch and send time. `notFound` carries the filters when nothing matches. |
| Update Scheduled Email | `PATCH /scheduled-emails/{id}` | `{}`. Moves the send time, and the batch when one is given. |
| Cancel Scheduled Email | `DELETE /scheduled-emails/{id}` | `{}`. |
| Update Scheduled Email Batch | `PATCH /scheduled-emails/batches/{batch_id}` | `object`, `batch_id`, `rescheduled_count` and the new `scheduled_at`. |
| Cancel Scheduled Email Batch | `DELETE /scheduled-emails/batches/{batch_id}` | `object`, `batch_id` and `canceled_count`. |
| Get API Key | `GET /api-keys/me` | The key's name and ID, its sending domain, organization and allowed source IPs, and the plan with its send quotas (`plan` is `null` without a subscription). Sends nothing. |
| Make API Call | Any path on `https://api.mailkube.com` | The status code, headers and body. Other hosts are refused, so the key is not sent elsewhere. |

## Send Email

- One of HTML Body, Text Body or Template ID is required. The API checks the rest and its message reaches the flow: a template excludes HTML and text, a Batch ID needs Schedule At.
- To, CC, BCC and Reply To split on commas and new lines outside double quotes, so `Jane Doe <jane@example.com>` and `"Doe, Jane" <jane@example.com>` each stay one recipient.
- Attachments are files picked in the Designer, sent base64-encoded. The whole message counts against the plan's message size limit (25 MB on the largest plan); a send whose files add up to more than 25 MB stops before any request.
- Schedule At sends later, at most 30 days ahead, and needs the Launch plan or above. Mailkube counts a scheduled send against the quota when it is scheduled.
- Idempotency Key makes the engine's retries safe: Mailkube sends the email once per key.

## Scheduled emails

- Find Scheduled Emails makes one request and returns one page: at most 10 emails, latest scheduled time first. Narrow the filters when the email you need is not among them. The list holds emails scheduled within 31 days of now; a sent email has left it.
- Only an email whose status is `scheduled` can be updated or canceled; the API refuses the others with `scheduled_email_not_pending`.
- The batch components act on the emails of the batch that are still scheduled and return the API's count. An unknown batch is not an error: its count is 0, so a flow can branch on the count.
- A Batch ID is 1 to 64 characters; one holding `/`, or `.` and `..`, is refused before a request.
- Scheduled Email IDs are the UUIDs Send Email returns; any other value is refused before a request.

## User-Agent

The Mailkube API refuses a request without a `User-Agent` header, or with a browser one. Every request, the key check included, sends `appmixer-mailkube/<version>`. An installation can replace it with the `userAgent` key of the connector's service configuration, in Backoffice > Services > `appmixer:mailkube` or with `PUT /service-config/appmixer:mailkube`. An empty value, or one holding a line break, is ignored.

## Errors and limits

- A client error other than 429 stops the message with the Mailkube error name, message and request ID, for example `Mailkube API error (422 validation_error): ... Request ID: ...`. A 5xx is thrown as a plain error, so the engine retries it.
- A 429 is retried up to 3 times after `Retry-After`. The connector quota follows the [per-key limits](https://docs.mailkube.com/api-reference/rate-limits): 10 sends per second (600 per minute), 60 calls per minute for scheduled emails and Make API Call, 20 per minute for batch operations, 15 per minute for Get API Key. The plan's send rate (4 per second on Free, up to 10) applies per organization.

## Tests

`artifacts/test/mailkube.test.js` has unit tests against `artifacts/test/fakeMailkubeApi.js`, an in-memory fake of the Mailkube API installed as `context.httpRequest`. `artifacts/test/flow.test.js` chains the components the way a flow runs them, each output feeding the next input, against the same fake. No test reaches the live API.

```bash
npm run test-unit -- mailkube
```

The end-to-end flows in `artifacts/test-flows/` run against the live API and need a key whose plan includes scheduled sending. They schedule emails 14 days ahead and cancel them, so a passing run delivers nothing; a run charges 3 recipients to the quota. `artifacts/test-flows/README.md` has the details.

- `test-flow-mailkube-scheduled-email.json`: Get API Key, Send Email (scheduled), Get, Update and Find Scheduled Email, then Cancel Scheduled Email.
- `test-flow-mailkube-batch.json`: Get API Key, two Send Email in one batch, Make API Call with a `batch_id` query parameter, Update Scheduled Email Batch, then Cancel Scheduled Email Batch.
