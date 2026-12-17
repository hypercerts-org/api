---
'@hypercerts-org/happyview-modules': minor
'@hypercerts-org/api': minor
---

You can now count the projects an account follows. Pass `collectionTypes=project` and `includeTotal=true` to `listEntityFollowing`. The optional `totalCount` counts each matching target once across all pages. Omit `collectionTypes` to include all valid relationships, even when the target is unavailable.
