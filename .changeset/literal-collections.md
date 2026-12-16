---
"@hypercerts-org/happyview-modules": patch
---

Every query now writes the endpoint's fixed collection names into the SQL instead of binding them, so PostgreSQL can use a partial index on a collection even when it reuses a prepared statement's generic plan. Request values stay bound. Results, query parameters and the cursor format are unchanged.
