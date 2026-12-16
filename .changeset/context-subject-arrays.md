---
"@hypercerts-org/happyview-modules": patch
---

The `subjects` filter of `listAttachments` and `listMeasurements` now finds records through PostgreSQL indexes on their `subjects` arrays instead of reading every attachment or measurement, for one subject or up to 100. The record validator's `migrate` builds the two indexes on its next deploy, concurrently, so HappyView keeps writing; on a large existing database that deploy's migrate step takes longer. Results, totals, query parameters and the cursor format are unchanged.
