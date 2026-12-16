---
'@hypercerts-org/happyview-modules': patch
---

The six searches trim the `search` term in linear time; a term with a long run of inner whitespace no longer costs seconds of CPU. Results are unchanged. `listEntityFollowing` filters follows whose subject is not a record AT-URI in SQL on every request, and stops after three page queries if rows it cannot list still come back, returning a cursor that resumes after them.
