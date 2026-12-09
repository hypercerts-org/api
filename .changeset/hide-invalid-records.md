---
'@hypercerts-org/happyview-modules': minor
---

Records that fail their Lexicon are now left out of every API response, as if they were never indexed. Lookups of such a record return `RecordNotFound`, and lists, totals and counts skip it. Run the record validator's migrations on HappyView's database before installing: if you set `HYPERCERTS_VALIDATION_DATABASE_URL` (a read-only database URL), the installer checks for `hc_validation.invalid_records` and refuses to install without it; without the URL it only warns. To keep returning invalid records, set the HappyView script variable `HYPERCERTS_HIDE_INVALID_RECORDS` to `false`.
