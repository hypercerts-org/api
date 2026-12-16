---
"@hypercerts-org/happyview-modules": patch
---

The `contributors` and `involvedActors` filters of `listActivities` and `searchActivities` now find activities through PostgreSQL indexes instead of reading every activity and its contributors, for one DID or up to 100. Inline identities, AT-URI identities in a requested account and linked contributor-information records still match as before. The record validator's `migrate` adds three SQL functions and builds the indexes on its next deploy, concurrently, so HappyView keeps writing; on a large existing database that deploy's migrate step takes longer. Run that `migrate` before installing this version: these two filters call the functions, so without them requests using the filters fail, even with `HYPERCERTS_HIDE_INVALID_RECORDS` set to `false`. With `HYPERCERTS_VALIDATION_DATABASE_URL` set, `install:api` now refuses to install until they exist. Results, totals, query parameters and the cursor format are unchanged.
