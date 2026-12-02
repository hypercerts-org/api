---
"@hypercerts-org/api": minor
---

`app.certified.badge.listBadgeAwards` accepts `issuedByDefinitionAuthor` and `responseMatch` (`"exact"` or `"uri"`), and `app.certified.badge.getBadgeAward` accepts `responseMatch`. A person's memberships are `listBadgeAwards({ subjects: [did], badgeTypes: ["membership"], issuedByDefinitionAuthor: true, responseMatch: "uri" })`. Neither parameter has a schema default, so the client sends them only when set; an API deployment that predates them rejects them with `InvalidRequest`.
