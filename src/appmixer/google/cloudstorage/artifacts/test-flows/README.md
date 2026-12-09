# Google Cloud Storage E2E flows

| Flow | Covers |
|------|--------|
| test-flow-buckets.json | CreateBucket, FindBuckets (prefix = the bucket the flow created), MakeApiCall (query parameters), DeleteBucket |
| test-flow-objects.json | UploadObject, GetObject, DownloadObject, UpdateObjectMetadata, CopyObject, ComposeObjects, FindObjects, DeleteObject (in a bucket the flow creates) |
| test-flow-triggers.json | NewBucket, NewOrUpdatedObject (polling, provoked after a 1 minute Wait) |

## Tenant-bound values

- **projectId** `appmixer-qa` (Google Cloud project "AppMixer QA") — the SetVariable of every flow and the New Bucket trigger property.
  On another tenant, replace it with a Google Cloud project the E2E account can create buckets in (billing enabled,
  Cloud Storage JSON API enabled). Buckets are created in `US-CENTRAL1` (always-free tier region).
- **account** `6a3658aeeef2f94db8fe59fd` — every Cloud Storage component carries it in `config.properties.account`,
  so `appmixer e2e import` binds this `appmixer:google` account (dev-automated-00001) and not the first one listed;
  it needs the devstorage scopes and access to the project. On another instance the ID does not exist and the
  import falls back to the first account of the service — or pass `-a <accountId>`.
- **appmixer-e2e-gcs-trigger** — a bucket in that project, created once by hand. The New or Updated
  Object trigger watches its `e2e-trigger/` prefix; the triggers flow uploads one object there and
  deletes it at the end.

Bucket names are globally unique, so every run creates `e2e-gcs-<b|o|t>-<timestamp>` and deletes it.
Run the triggers flow on its own: New Bucket also sees the buckets created by the other two flows
if they run at the same time in the same project.
