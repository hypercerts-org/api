---
'@hypercerts-org/happyview-modules': minor
'@hypercerts-org/api': minor
---

All standard record lists now accept `includeTotal=true`. This adds exact totals for profiles, organizations, badge definitions and responses, locations, attachments, acknowledgements, evaluations, measurements, features, contributions, contributor information, rights, vocabulary tags, work-scope tags and EVM links.

`totalCount` counts records matching the filters before pagination, even on an empty page. Omit the flag to skip counting.
