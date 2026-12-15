---
"@hypercerts-org/happyview-modules": patch
---

`searchProfiles`, `searchOrganizations` and `searchBadgeDefinitions` now use PostgreSQL trigram indexes for literal substring searches with at least three consecutive letters or digits, as `searchActivities` and `searchCollections` do. Shorter terms read each candidate record once instead of several times. The record validator's `migrate` builds the three indexes on its next deploy, concurrently, so HappyView keeps writing; on a large existing database that deploy's migrate step takes longer. Results, query parameters and the cursor format are unchanged.
