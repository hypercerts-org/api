---
"@hypercerts-org/happyview-modules": patch
---

Every list now parses each candidate record's JSON once per query instead of once for every field it reads: the standard record lists and searches, `listActivities`, `listCollections`, `listReceipts`, `listBadgeAwards`, follows, likes, reposts and recent follows. `listBadgeAwards` also joins the badge definition and recipient response to the returned page only, unless a `badgeTypes` or `responses` filter needs them earlier. Results, query parameters and the cursor format are unchanged.
