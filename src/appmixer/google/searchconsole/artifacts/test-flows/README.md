# Google Search Console E2E test flows

| Flow | Covers | Needs |
|------|--------|-------|
| test-flow-search-analytics.json | Find Sites, Query Search Analytics, Inspect URL | a verified property the account owns |
| test-flow-sites.json | Add Site, Get Site, Find Sites, Delete Site | nothing (creates and deletes its own property) |
| test-flow-sitemaps.json | Find Sites, Submit Sitemap, Get Sitemap, Find Sitemaps, Delete Sitemap | a verified property the account owns |
| test-flow-make-api-call.json | Make API Call | nothing |
| test-flow-trigger-new-site.json | New Site (polling) | nothing (adds and deletes its own property) |
| test-flow-trigger-sitemap-processed.json | Sitemap Processed (polling) | **manual**, see below |

## Account

Connect a Google account (the shared `appmixer:google` service) with the scope
`https://www.googleapis.com/auth/webmasters`. Every component asks for this one scope, so one
connection covers the whole module.

## Test data

- **Owned property.** The search analytics and sitemaps flows take the first property that
  Find Sites returns with Permission Level *Owner*. The account must own at least one verified
  property in Search Console. A Domain property (`sc-domain:example.com`) and a URL-prefix
  property (`https://www.example.com/`) both work.
- **Sitemaps.** The sitemaps flow submits `/appmixer-e2e-<timestamp>-sitemap.xml` on that
  property and deletes it again. The file does not have to exist: Search Console accepts the
  submission and records a fetch error later.
- **Sites.** The sites flow and the New Site trigger flow add an unverified URL-prefix property
  `https://appmixer-e2e-…example.com/` and delete it at the end. If a run is interrupted, delete
  leftover `appmixer-e2e-` properties in Search Console.
- **Search Analytics.** A property without traffic answers with no rows; the flow only asserts
  that the query was answered.

## Manual flow

`test-flow-trigger-sitemap-processed.json` is marked manual (`customFields.manual`). Google
downloads sitemaps on its own schedule, so the flow cannot provoke the event. Set the trigger's
Site URL to an owned property with a submitted sitemap, start the flow and wait for Google's
next download.
