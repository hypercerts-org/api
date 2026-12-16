---
'@hypercerts-org/happyview-modules': minor
'@hypercerts-org/api': patch
---

Resolve mutable strong-reference projections by AT-URI while preserving each reference's original pinned CID beside the resolved `record.cid`.

- `org.hypercerts.collection.listCollectionItems` now returns the current indexed activity, collection summary or feature at `itemIdentifier.uri` instead of `record: null` after an item is edited.
- Collection `location` and `tags` projections (`getCollection`, `listCollections`, `searchCollections`) now match by AT-URI, matching how actor organization locations already resolve.
- Activity `contributorInformation` hydration (`getActivity`, `listActivities`, `searchActivities`) and `contributors` / `involvedActors` filtering now match contributor-information records by AT-URI.

Callers that need strict version verification can still compare the reference's `cid` against the resolved record's `cid`. Badge award definition and recipient-response projections continue to require exact CID matches.
