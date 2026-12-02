---
"@hypercerts-org/api": minor
---

`app.certified.badge.listBadgeAwards` accepts `issuedByDefinitionAuthor`, `responseMatch` and `definitionMatch` (each match `"exact"` or `"uri"`), and `app.certified.badge.getBadgeAward` accepts `responseMatch` and `definitionMatch`. A person's memberships are `listBadgeAwards({ subjects: [did], badgeTypes: ["membership"], issuedByDefinitionAuthor: true, responseMatch: "uri", definitionMatch: "uri" })`. None of these parameters has a schema default, so the client sends them only when set; an API deployment that predates them rejects them with `InvalidRequest`.
