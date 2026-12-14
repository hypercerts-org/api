---
'@hypercerts-org/happyview-modules': patch
'@hypercerts-org/api': patch
---

Shared query parameters are described the same way on every endpoint: `includeTotal`, `uris`, `authors` and `hasOrganizationRecord` now use one wording each, with an added sentence only where an endpoint differs. Every `cursor` parameter now declares its 8,192-character limit, which the API already enforced. `listReceipts`, `listLocations` and `listAttachments` validate `uris` with the same parser as the other lists, so an invalid value gets the same error message everywhere. Results are unchanged.
