---
"@hypercerts-org/happyview-modules": patch
---

Badge subject, definition and response lookups and funding receipt filters can now use PostgreSQL indexes. The record validator's `migrate` builds them on its next deploy, concurrently, so HappyView keeps writing; on a large existing database that deploy's migrate step takes longer. The query parameters, results and cursor format are unchanged.
