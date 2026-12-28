---
'@hypercerts-org/happyview-modules': patch
---

Activities whose contributors name their own `$type` no longer fail response validation. The API copied that `$type` into its own `contributors` entries, where typed clients expect a different one, so one such activity made a whole page of results fail. The items of `listCollectionItems` had the same problem. The original `record` is returned unchanged.
