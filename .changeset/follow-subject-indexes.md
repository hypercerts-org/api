---
"@hypercerts-org/happyview-modules": patch
---

`listActorFollowers`, `listEntityFollowers` and `getFollowerCounts` now find follows by their subject through PostgreSQL indexes instead of reading every follow record. The record validator's `migrate` builds the two indexes on its next deploy, concurrently, so HappyView keeps writing; on a large existing database that deploy's migrate step takes longer. Results, query parameters and the cursor format are unchanged.
