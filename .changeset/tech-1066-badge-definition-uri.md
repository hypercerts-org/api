---
'@hypercerts-org/happyview-modules': patch
---

`getBadgeAward` and `listBadgeAwards` now resolve an award's badge definition by AT-URI using the current indexed version, so awards made before a definition was edited keep their `badge` and still match the `badgeTypes` filter. Recipient response lookups still require the exact award version.
