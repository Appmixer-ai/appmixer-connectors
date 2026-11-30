# Mailkube connector

This connector calls the [Mailkube](https://mailkube.com) transactional email API at `https://api.mailkube.com/mta/v1` through `context.httpRequest`.

Create an API key in Mailkube under [Domain → Credentials → API](https://app.mailkube.com/domain/credentials#api) and enter it in the connector authentication field. A key belongs to one sending domain and is sent as `Authorization: Bearer <key>`. The connector validates it with `GET /api-keys/me`, which sends nothing, and names the account after the key and its domain. A key with a source-IP allowlist must allow the addresses your workflows run from.

## Components

| Component | Endpoint | Output |
| -- | -- | -- |
| Get API Key | `GET /api-keys/me` | The key's name and ID, its sending domain, organization and allowed source IPs, and the plan with its send quotas (`plan` is `null` without a subscription). Sends nothing. |
| Make API Call | Any path on `https://api.mailkube.com` | The status code, headers and body. Other hosts are refused, so the key is not sent elsewhere. |

## User-Agent

The Mailkube API refuses a request without a `User-Agent` header, or with a browser one. Every request, the key check included, sends `appmixer-mailkube/<version>`. An installation can replace it with the `userAgent` key of the connector's service configuration, in Backoffice > Services > `appmixer:mailkube` or with `PUT /service-config/appmixer:mailkube`. An empty value, or one holding a line break, is ignored.

## Errors and limits

- A client error other than 429 stops the message with the Mailkube error name, message and request ID, for example `Mailkube API error (422 validation_error): ... Request ID: ...`. A 5xx is thrown as a plain error, so the engine retries it.
- A 429 is retried up to 3 times after `Retry-After`. The connector quota follows the [per-key limits](https://docs.mailkube.com/api-reference/rate-limits): 60 calls per minute for scheduled emails and Make API Call, 15 per minute for Get API Key.

## Tests

`artifacts/test/mailkube.test.js` has unit tests against `artifacts/test/fakeMailkubeApi.js`, an in-memory fake of the Mailkube API installed as `context.httpRequest`. No test reaches the live API.

```bash
npm run test-unit -- mailkube
```
