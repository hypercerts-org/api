---
'@hypercerts-org/happyview-modules': minor
'@hypercerts-org/api': minor
---

`listProfiles` and `listOrganizations` now accept `includeTotal=true` to return `totalCount` alongside the page. It counts matching records before pagination, even on an empty page. Organization filters apply to the count. Omit the flag to skip the count.
