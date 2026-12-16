---
'@hypercerts-org/happyview-modules': minor
'@hypercerts-org/api': minor
---

You can now get how many times each badge has been awarded together with its definition. Pass `includeAwardCount=true` to `listBadgeDefinitions`, `searchBadgeDefinitions` or `getBadgeDefinition`, and each definition gets an `awardCount`, computed in one extra query per page. It counts the awards `listBadgeAwards` returns for that definition with `responses` accepted and unanswered, limited to the definition's `allowedIssuers` when they name any DID. It counts awards, not distinct recipients. Without the flag, responses are unchanged.
