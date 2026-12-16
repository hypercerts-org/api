---
'@hypercerts-org/happyview-modules': minor
'@hypercerts-org/api': patch
---

`searchActivities` and `searchCollections` now also match text in inline long descriptions (`description.value`). Searches use the same case-insensitive literal substring matching as titles and short descriptions. Leaflet documents and external descriptions are excluded.
