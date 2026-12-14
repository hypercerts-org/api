---
'@hypercerts-org/happyview-modules': patch
---

`searchActivities` and `searchCollections` can use an optional PostgreSQL trigram index for literal substring searches. To opt in, install `pg_trgm`, apply `happyview-modules/sql/search-trigrams.sql` and set the HappyView script variable `HYPERCERTS_SEARCH_TRIGRAMS` to `true`. Existing deployments need no changes.
