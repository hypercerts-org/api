---
"@hypercerts-org/happyview-modules": minor
---

Read badge memberships. `app.certified.badge.listBadgeAwards` takes `issuedByDefinitionAuthor=true` to return only awards published by the account that published the referenced definition (the DID in the award's `badge.uri`), so an unrelated account cannot claim someone is a member of another organization. `listBadgeAwards` and `getBadgeAward` take `responseMatch=uri` to match the recipient's response by award URI alone, so consent survives an edit to the award, such as setting `validUntil` to end a membership. Only a response written by the award's subject counts, as before. Without these parameters, responses are unchanged: no issuer filter, and a response must name the award's current CID.
