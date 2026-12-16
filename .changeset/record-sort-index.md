---
"@hypercerts-org/happyview-modules": patch
---

Chronological list pages no longer sort the whole collection. The record validator's `migrate` adds `hc_record_sort_at`, an SQL function that computes the timestamp every list sorts by (the record's `createdAt` when valid, otherwise when it was indexed), and builds an index on it, concurrently, so HappyView keeps writing. Pages filtered only by author or URI now read `limit + 1` entries from that index: on a production snapshot, a page of `listReceipts` went from 237 to 5 ms and `listBadgeAwards` from 103 to 7 ms, and every standard list answers in under 30 ms. Pages with other filters keep their own indexes. Run that `migrate` before installing this version: every chronological list calls the function, so without it they fail. With `HYPERCERTS_VALIDATION_DATABASE_URL` set, `install:api` now refuses to install until it exists. Results, totals, query parameters and the cursor format are unchanged.
