---
'@hypercerts-org/happyview-modules': patch
---

`searchActivities` and `searchCollections` use a PostgreSQL trigram index for literal substring searches with at least three consecutive letters or digits. The record validator's `migrate` enables `pg_trgm` and builds the index on its next deploy, concurrently, so HappyView keeps writing. Search results are unchanged.
