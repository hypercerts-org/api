---
"@hypercerts-org/happyview-modules": patch
---

Add optional PostgreSQL indexes for badge subjects, definitions, responses and funding receipt filters. Operators can run `happyview-modules/sql/query-indexes.sql` with `psql` in autocommit mode. The installer does not change the database. The query parameters, results and cursor format are unchanged.
