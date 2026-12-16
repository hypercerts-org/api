---
'@hypercerts-org/happyview-modules': minor
'@hypercerts-org/api': minor
---

You can now count an account's likes and reposts. Pass `includeTotal=true` to `getActorLikes` or `getActorReposts` for a `totalCount` of the distinct subjects the account liked or reposted, before cursor and limit and also on an empty page. Without the flag, responses are unchanged. `getLikes`, `getReposts`, `listActorFollowers`, `listActorFollowing` and `listEntityFollowers` now accept `includeTotal` too, so clients can send the same parameters to every relationship list; they keep returning their totals whatever its value. A total beyond 2^53 − 1 now fails `getLikes` and `getReposts` with their query error, as it already did for the other lists. The `listRecentFollows` and `listCollectionItems` descriptions now state why they have no total or `sortDirection`.
