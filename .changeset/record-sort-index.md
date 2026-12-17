---
"@hypercerts-org/happyview-modules": patch
---

Chronological list pages without a filter no longer sort the whole collection: they read `limit + 1` entries from the `hc_record_sort` index, which the record validator's migrations 012 and 013 add. Pages filtered by record URIs, author, a JSON field or a search keep their current path. Results, totals, query parameters and the cursor format are unchanged. Run the record validator's `migrate` before installing this version: these pages call `hc_record_sort_at` and require a valid `hc_record_sort` index, so without them they fail or regress. With `HYPERCERTS_VALIDATION_DATABASE_URL` set, `install:api` now refuses to install until both exist and the index is valid.
