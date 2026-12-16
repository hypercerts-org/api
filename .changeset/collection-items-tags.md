---
"@hypercerts-org/happyview-modules": patch
---

The `itemUris` and `tagUris` filters of `listCollections` and `searchCollections` now find collections through PostgreSQL indexes on their `items` and `tags` arrays instead of reading every collection, for one value or up to 100. `tagUris` still requires every supplied tag. The record validator's `migrate` builds the two indexes on its next deploy, concurrently, so HappyView keeps writing; on a large existing database that deploy's migrate step takes longer. Results, totals, query parameters and the cursor format are unchanged.
