---
"@hypercerts-org/happyview-modules": patch
---

`searchProfiles`, `searchOrganizations` and `searchBadgeDefinitions` now use PostgreSQL trigram indexes for literal substring searches with at least three consecutive letters or digits, as `searchActivities` and `searchCollections` do. `searchOrganizations` uses the index for legal names and checks each organization's own profile, so terms common among personal profiles stay as fast as before. Shorter terms read each candidate record once instead of several times. A term in almost every name can take somewhat longer than before, as for activities and collections. The record validator's `migrate` builds the three indexes on its next deploy, concurrently, so HappyView keeps writing; on a large existing database that deploy's migrate step takes longer. Results, query parameters and the cursor format are unchanged.
