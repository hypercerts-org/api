---
"@hypercerts-org/api": minor
---

`app.certified.badge.listBadgeAwards` accepts `issuedByDefinitionAuthor`, `responseMatch` and `definitionMatch` (each match `"exact"` or `"uri"`), and `app.certified.badge.getBadgeAward` accepts `responseMatch` and `definitionMatch`. A person's memberships for public display are `listBadgeAwards({ subjects: [did], badgeTypes: ["membership"], issuedByDefinitionAuthor: true, responseMatch: "uri", definitionMatch: "uri", responses: ["accepted"] })`. Keep `responses: ["accepted"]` on public views: any account can award its own `membership` badge to anyone, and only the member's acceptance tells them apart.

- `responseStatus` is the classification of the subject's latest considered response, by `createdAt` and then the greater record key: `accepted` or `rejected` as written, any other value `unanswered`. `recipientResponse` is that response whatever its value. The default `exact` considers only responses naming the award's current CID; `uri` considers every response to the award's URI.
- With `responseMatch: "uri"`, an acceptance survives any later edit by the issuer that keeps the subject, including a new role `note`, new dates, or the award pointed at another definition. The server keeps only current versions, so it cannot know what was accepted. When `recipientResponse.record.badgeAward.cid !== award.cid`, the award changed after the member answered; compare them if an edit should need new consent.
- With `definitionMatch: "uri"`, `badge` is the definition's current version. `badge.cid !== award.record.badge.cid` means it changed after the award named it.
- `getBadgeAward` applies no issuer check. Check that `record.badge.uri` starts with `at://${award.did}/app.certified.badge.definition/` yourself.

**Deploy order:** these parameters work only against an API deployment running the `@hypercerts-org/happyview-modules` release that adds them, so upgrade the deployment before releasing a client that sets them. None has a schema default, so the client sends a parameter only when you set it. An older deployment rejects any parameter that is sent, including an explicit `issuedByDefinitionAuthor: false`, with HTTP 500, `error: "script_error"` and `message: "runtime error: InvalidRequest: unknown query parameter"`. Omit a parameter rather than passing its default.
