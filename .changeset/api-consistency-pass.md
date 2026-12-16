---
'@hypercerts-org/happyview-modules': patch
'@hypercerts-org/api': patch
---

Shared query parameters are described the same way on every endpoint: `includeTotal`, `uris`, `authors` and `hasOrganizationRecord` now use one wording each, with an added sentence only where an endpoint differs. Queries that enforce the shared 8,192-character cursor limit now declare it. `listVocabTags` and `listRecentFollows` keep their own cursor formats without that limit. `listReceipts`, `listLocations` and `listAttachments` validate `uris` with the same parser as the other lists, so an invalid value gets the same error message everywhere. Results are unchanged.
