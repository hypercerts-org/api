---
"@hypercerts-org/happyview-modules": patch
---

The `evaluators` filter of `listEvaluations` now finds evaluations through a PostgreSQL index on their `evaluators` array instead of reading every evaluation, for one evaluator DID or up to 100. The record validator's `migrate` builds the index on its next deploy, concurrently, so HappyView keeps writing; on a large existing database that deploy's migrate step takes longer. Results, totals, query parameters and the cursor format are unchanged.
