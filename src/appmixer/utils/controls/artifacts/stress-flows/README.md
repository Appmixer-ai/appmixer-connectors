# Nested Each loops stress test

Nested `Each` loops started by a webhook with a big payload, the shape of the flow behind
[appmixer-core#5695](https://github.com/Appmixer-ai/appmixer-core/issues/5695): the webhook output is
stored as one big `messageScopes` document that every item of every loop refers to.

It is not an E2E test and must not be moved to `test-flows/`: it measures, and it puts load on the instance.

```
Webhook -> Each L1 -> Each L2 -> ... -> Body -> Continue L2 -> Continue L1 -> After the loops
```

`run.js` generates the flow, runs it on the instance the `appmixer` CLI is logged in to (or
`APPMIXER_URL` + `APPMIXER_TOKEN`), measures it, stops it and deletes it. A second small flow, the canary,
answers a webhook every 2 seconds meanwhile and shows what the load does to other flows. The token has to
belong to an admin (`/system/stats`, `/system/health`).

```bash
node run.js --mode bound-sequential --sizes 5x10 --payload 1000
```

- `--mode` - `bound-sequential`, `bound-parallel` (engine-tracked loops, `loop: { eachId }`, engine 6.6) or
  `legacy-sequential` (Continue Each confirms over the webhook, Item Timeout).
- `--sizes` - items per level, outermost first. `5x10` is two nested loops, `2x5x5` three.
- `--payload` - webhook payload in KB. The default `LIMIT_WEBHOOK_BYTES` of the engine is 1 MiB.
- `--body-reads` - `webhook`: the loop body reads a webhook variable, so the engine loads the big scope for
  every item. `item`: it reads the item only.
- `--runs` - webhook calls at the same moment, i.e. overlapping runs of the flow.
- `--timeout` - seconds to wait for the runs. `--keep` leaves the stopped flow on the instance.
  `--json <file>` appends the full result. `--print` prints the flow only.

## Reading the result

- `finished` / `correct` - runs that reached the step after the loops, and those whose nested `Result` holds
  every item in order. This is the correctness check. Do not count log records instead: the instance log can
  miss some.
- `endTimes` minus `start` - duration of each run.
- `canary` - webhook round trip of the small flow in ms, before and during the load.
- `statsBefore` / `statsAfter` (in the `--json` file) - collection sizes. They cover the whole instance, so
  other traffic shows in them too.
- Not measured: the `timeoutIds` and `continuityScopeIds` arrays of the big scope document. They need access to
  the database.
