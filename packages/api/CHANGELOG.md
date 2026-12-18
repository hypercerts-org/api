# @hypercerts-org/api

## 0.7.0

### Minor Changes

- [#156](https://github.com/hypercerts-org/api/pull/156) [`d8e447c`](https://github.com/hypercerts-org/api/commit/d8e447cdcbab1a6f196055ff36599fb60a30e338) Thanks [@kristoferlund](https://github.com/kristoferlund)! - `app.certified.actor.getOrganization` now accepts a handle or DID in `actor`, like `getActor` and `getProfile`. All three resolve a handle with one `blue.microcosm.identity.resolveMiniDoc` lookup that checks it both ways, so they accept and reject the same handles. `getProfile` no longer calls `com.atproto.identity.resolveHandle` and now rejects a handle whose DID does not claim it back with `HandleResolutionFailed`: before, a domain pointed at another account's DID returned that account's profile. DID input to `getProfile` and `getOrganization` makes no resolver call. `getOrganization`'s `InvalidRequest` message now reads "actor must be a valid DID or handle", and it declares `HandleResolverConfigError` and `HandleResolutionFailed`. Every other account parameter stays DID-only (see CONTRIBUTING.md, Account identifiers).

- [#132](https://github.com/hypercerts-org/api/pull/132) [`0c3c9d3`](https://github.com/hypercerts-org/api/commit/0c3c9d334be14fa99c7488c7654640af2ab7e2c0) Thanks [@kristoferlund](https://github.com/kristoferlund)! - `app.certified.actor.getActor` now accepts a handle or DID in `actor`. Clients can load a profile, organization and primary location by handle without a preliminary `getProfile` request. The configured resolver must support `blue.microcosm.identity.resolveMiniDoc` by handle. An unresolved handle raises `HandleResolutionFailed`; an invalid resolver origin raises `HandleResolverConfigError`. DID lookups still return a view if handle resolution fails. `getActors` remains DID-only.

- [#138](https://github.com/hypercerts-org/api/pull/138) [`8efd95c`](https://github.com/hypercerts-org/api/commit/8efd95ca01517bab845726fb4ae60c5a1b04b3f9) Thanks [@kristoferlund](https://github.com/kristoferlund)! - You can now get how many times each badge has been awarded together with its definition. Pass `includeAwardCount=true` to `listBadgeDefinitions`, `searchBadgeDefinitions` or `getBadgeDefinition`, and each definition gets an `awardCount`, computed in one extra query per page. It counts the awards `listBadgeAwards` returns for that definition with `responses` accepted and unanswered, limited to the definition's `allowedIssuers` when they name any DID. It counts awards, not distinct recipients. Without the flag, responses are unchanged.

- [#135](https://github.com/hypercerts-org/api/pull/135) [`b50b8a4`](https://github.com/hypercerts-org/api/commit/b50b8a428940fab606758bf6d9332e4609e7045b) Thanks [@kristoferlund](https://github.com/kristoferlund)! - You can now count the projects an account follows. Pass `collectionTypes=project` and `includeTotal=true` to `listEntityFollowing`. The optional `totalCount` counts each matching target once across all pages. Omit `collectionTypes` to include all valid relationships, even when the target is unavailable.

- [#139](https://github.com/hypercerts-org/api/pull/139) [`0342cf1`](https://github.com/hypercerts-org/api/commit/0342cf171d6612bf2e03a65ae445884ccbf2847c) Thanks [@kristoferlund](https://github.com/kristoferlund)! - Account lists can now leave out organizations and unlisted accounts before paging. `listProfiles` and `searchProfiles` accept `hasOrganizationRecord` (`false` keeps accounts without an organization record) and `excludeUnlisted`; `listOrganizations` and `searchOrganizations` accept `excludeUnlisted`. `excludeUnlisted=true` leaves out only organizations whose visibility is explicitly `unlisted`, and is rejected together with `visibility=unlisted`. Totals count with the same filters. Without the new parameters, responses are unchanged.

- [#135](https://github.com/hypercerts-org/api/pull/135) [`32a80bc`](https://github.com/hypercerts-org/api/commit/32a80bccc1cf065dad24dc3cebfd02668a6c907e) Thanks [@kristoferlund](https://github.com/kristoferlund)! - All standard record lists now accept `includeTotal=true`. This adds exact totals for profiles, organizations, badge definitions and responses, locations, attachments, acknowledgements, evaluations, measurements, features, contributions, contributor information, rights, vocabulary tags, work-scope tags and EVM links.

  `totalCount` counts records matching the filters before pagination, even on an empty page. Omit the flag to skip counting.

- [#136](https://github.com/hypercerts-org/api/pull/136) [`c8456eb`](https://github.com/hypercerts-org/api/commit/c8456eb609f798b82a592ad10c0a0dfadb5b2660) Thanks [@kristoferlund](https://github.com/kristoferlund)! - Fetch multiple records by AT-URI on all 13 remaining non-actor record lists and `searchBadgeDefinitions`. Repeat `uris` up to 100 times to select current records in the endpoint's usual sort order. Existing filters, pagination and optional totals apply to that selection.

  On `listBadgeAwards`, use `uris` for awards and `badgeUris` for badge definitions.

- [#153](https://github.com/hypercerts-org/api/pull/153) [`2c6de4b`](https://github.com/hypercerts-org/api/commit/2c6de4b65e03baed09fbe93051822b44d26db3b3) Thanks [@kristoferlund](https://github.com/kristoferlund)! - You can now count an account's likes and reposts. Pass `includeTotal=true` to `getActorLikes` or `getActorReposts` for a `totalCount` of the distinct subjects the account liked or reposted, before cursor and limit and also on an empty page. Without the flag, responses are unchanged. `getLikes`, `getReposts`, `listActorFollowers`, `listActorFollowing` and `listEntityFollowers` now accept `includeTotal` too, so clients can send the same parameters to every relationship list; they keep returning their totals whatever its value. A total beyond 2^53 − 1 now fails `getLikes` and `getReposts` with their query error, as it already did for the other lists. The `listRecentFollows` and `listCollectionItems` descriptions now state why they have no total or `sortDirection`.

- [#155](https://github.com/hypercerts-org/api/pull/155) [`fa3b773`](https://github.com/hypercerts-org/api/commit/fa3b773ff6c1dff3f1156d6c42803e0a20a9f401) Thanks [@kristoferlund](https://github.com/kristoferlund)! - Add `app.certified.actor.searchActors`, which finds people and organizations by name in one call: a profile's `displayName` or an organization's `legalName` (not descriptions, handles or DIDs). It returns one `actorView` per account, even when both names match, including organizations without a profile. Views are built as `getActors` builds them, so `handle` is omitted. The endpoint follows the search conventions: a required, trimmed, literal and case-insensitive `search`, `sortBy=createdAt` (the earlier of the account's profile and organization records) or `relevance` (the better of the two names), `sortDirection`, `limit`, `cursor`, and an opt-in `includeTotal` that counts accounts. Filter by `actors`, `hasOrganizationRecord` and `excludeUnlisted`. Known gaps, stated in the Lexicon: no accent folding, no Turkish dotless i, and a `+` in the query string is a literal plus. `@hypercerts-org/api` adds the generated query definitions and types.

- [#140](https://github.com/hypercerts-org/api/pull/140) [`c5faae8`](https://github.com/hypercerts-org/api/commit/c5faae87a03b48a06570048ce3b9f73fd22a78ef) Thanks [@kristoferlund](https://github.com/kristoferlund)! - The five search endpoints (`searchProfiles`, `searchOrganizations`, `searchActivities`, `searchCollections` and `searchBadgeDefinitions`) accept `sortBy=relevance`. Results are ranked across all pages: a name equal to the search term first, then names starting with it, names with a word starting with it, names containing it, and finally matches in other fields such as the description. Ties keep newest-first order (or oldest-first with `sortDirection=asc`). Organizations rank by the better of their legal name and profile display name. Relevance cursors are bound to `sortBy`. The default, `sortBy=createdAt`, returns the same results as before.

- [#154](https://github.com/hypercerts-org/api/pull/154) [`1217f81`](https://github.com/hypercerts-org/api/commit/1217f81aa61e667b8af00fbedfa6b4e22e91fffb) Thanks [@kristoferlund](https://github.com/kristoferlund)! - You can now count search results. Pass `includeTotal=true` to `searchActivities`, `searchCollections`, `searchBadgeDefinitions`, `searchProfiles` or `searchOrganizations` for a `totalCount` of the visible records matching the search term and every filter, before cursor and limit and also on an empty page, with `sortBy=createdAt` or `sortBy=relevance`. Without the flag, or with `false`, responses are unchanged; previously the searches rejected the parameter. The five search Lexicons now describe `search`, `sortDirection`, `limit`, `cursor` and the output `cursor` with the same wording, and `searchProfiles` and `searchOrganizations` state why they filter accounts by `actors` instead of `authors` and `uris`. The search conventions are documented in `CONTRIBUTING.md` under "Search endpoints".

### Patch Changes

- [#141](https://github.com/hypercerts-org/api/pull/141) [`e1c4e6d`](https://github.com/hypercerts-org/api/commit/e1c4e6dbf0d53c64a47ac49a36ba18d39f158d1d) Thanks [@kristoferlund](https://github.com/kristoferlund)! - Shared query parameters are described the same way on every endpoint: `includeTotal`, `uris`, `authors` and `hasOrganizationRecord` now use one wording each, with an added sentence only where an endpoint differs. Queries that enforce the shared 8,192-character cursor limit now declare it. `listVocabTags` and `listRecentFollows` keep their own cursor formats without that limit. `listReceipts`, `listLocations` and `listAttachments` validate `uris` with the same parser as the other lists, so an invalid value gets the same error message everywhere. Results are unchanged.

- [#137](https://github.com/hypercerts-org/api/pull/137) [`096aa55`](https://github.com/hypercerts-org/api/commit/096aa557789abfbc8c4300e48851f702d7dd6ea1) Thanks [@kristoferlund](https://github.com/kristoferlund)! - Resolve mutable strong-reference projections by AT-URI while preserving each reference's original pinned CID beside the resolved `record.cid`.
  - `org.hypercerts.collection.listCollectionItems` now returns the current indexed activity, collection summary or feature at `itemIdentifier.uri` instead of `record: null` after an item is edited.
  - Collection `location` and `tags` projections (`getCollection`, `listCollections`, `searchCollections`) now match by AT-URI, matching how actor organization locations already resolve.
  - Activity `contributorInformation` hydration (`getActivity`, `listActivities`, `searchActivities`) and `contributors` / `involvedActors` filtering now match contributor-information records by AT-URI.

  Callers that need strict version verification can still compare the reference's `cid` against the resolved record's `cid`. Badge award definition and recipient-response projections continue to require exact CID matches.

- [#129](https://github.com/hypercerts-org/api/pull/129) [`0ede95d`](https://github.com/hypercerts-org/api/commit/0ede95d0384add6edbe60b9b0e2f16f91de2a671) Thanks [@kristoferlund](https://github.com/kristoferlund)! - `searchActivities` and `searchCollections` now also match text in inline long descriptions (`description.value`). Searches use the same case-insensitive literal substring matching as titles and short descriptions. Leaflet documents and external descriptions are excluded.

## 0.6.1

### Patch Changes

- [#107](https://github.com/hypercerts-org/api/pull/107) [`00f4ad5`](https://github.com/hypercerts-org/api/commit/00f4ad5b8a4bb3655e2216bf64b769f90c4b281e) Thanks [@Kzoeps](https://github.com/Kzoeps)! - `listFeatures` now documents the same 8192-character cursor limit as the other list endpoints (it said 32768). Cursors the API returns are far shorter, so paging is unaffected.

## 0.6.0

### Minor Changes

- [#112](https://github.com/hypercerts-org/api/pull/112) [`7135934`](https://github.com/hypercerts-org/api/commit/71359345f4b6213479f3c0f38b6e00ebad29957f) Thanks [@Kzoeps](https://github.com/Kzoeps)! - Version 1.0.0 was published by mistake. This release replaces it and continues from 0.5.0. Use 0.6.0 and do not use 1.0.0. It includes everything 1.0.0 contained:
  - [#103](https://github.com/hypercerts-org/api/pull/103): Added DID-only `app.certified.actor.getActor` and `getActors` queries. **Breaking:** replace `app.certified.actor.getOrganization.OrganizationActorView` with `org.hypercerts.api.defs.ActorView`, and import `LocationRecordView` from the same shared namespace. Narrow `actor.organization` before accessing it: the shared TypeScript type allows null even though existing organization queries keep their response shapes.
  - [#98](https://github.com/hypercerts-org/api/pull/98): Activity and collection lists can optionally return an exact total for records matching the supplied filters. Set `includeTotal=true` to receive `totalCount`, counted before cursor and page limit, including on empty pages.
  - [#101](https://github.com/hypercerts-org/api/pull/101): Set `includeTotal=true` on `org.hypercerts.funding.listReceipts` to get `totalCount`: the number of matching indexed receipts before pagination, even on an empty page. Omit the flag or set it to `false` to skip counting.
  - [#106](https://github.com/hypercerts-org/api/pull/106): `app.certified.actor.getProfile` now resolves handles through `https://slingshot.microcosm.blue` when the HappyView script variable `HYPERCERTS_HANDLE_RESOLVER_URL` is unset. A valid value still overrides it; an invalid value still fails with `HandleResolverConfigError`. `pnpm install:api` no longer prompts for, reads or creates that variable, so it does not need `script-variables:*` permissions; existing values are kept. Operators who relied on the installer to set it must set it in HappyView directly.

## 1.0.0 (published by mistake; superseded by 0.6.0)

### Major Changes (breaking, but released as part of 0.6.0)

- [#103](https://github.com/hypercerts-org/api/pull/103) [`f1cf4ab`](https://github.com/hypercerts-org/api/commit/f1cf4abf4853d3a12862c3c1cfaf05fded7df375) Thanks [@Kzoeps](https://github.com/Kzoeps)! - Added DID-only `app.certified.actor.getActor` and `getActors` queries.

  Replace `app.certified.actor.getOrganization.OrganizationActorView` with `org.hypercerts.api.defs.ActorView` and import `LocationRecordView` from the same shared namespace. Narrow `actor.organization` before accessing it: the shared TypeScript type allows null even though existing organization queries keep their response shapes.

### Minor Changes

- [#98](https://github.com/hypercerts-org/api/pull/98) [`0e95364`](https://github.com/hypercerts-org/api/commit/0e9536487a17ea771d20bb68319892bb90be596f) Thanks [@Kzoeps](https://github.com/Kzoeps)! - Activity and collection lists can optionally return an exact total for records matching the supplied filters. Set `includeTotal=true` to receive `totalCount`, counted before cursor and page limit, including on empty pages.

- [#101](https://github.com/hypercerts-org/api/pull/101) [`2e8600f`](https://github.com/hypercerts-org/api/commit/2e8600f4986ad6cc72b1873aa1e3eaf7604e23db) Thanks [@Kzoeps](https://github.com/Kzoeps)! - Set `includeTotal=true` on `org.hypercerts.funding.listReceipts` to get `totalCount`: the number of matching indexed receipts before pagination, even on an empty page. Omit the flag or set it to `false` to skip counting.

### Patch Changes

- [#106](https://github.com/hypercerts-org/api/pull/106) [`34003e2`](https://github.com/hypercerts-org/api/commit/34003e299bbb6661d0830d8abd5f7ccb86531043) Thanks [@Kzoeps](https://github.com/Kzoeps)! - `app.certified.actor.getProfile` now resolves handles through `https://slingshot.microcosm.blue` when the HappyView script variable `HYPERCERTS_HANDLE_RESOLVER_URL` is unset. A valid value still overrides it; an invalid value still fails with `HandleResolverConfigError`. `pnpm install:api` no longer prompts for, reads or creates that variable, so it does not need `script-variables:*` permissions; existing values are kept. Operators who relied on the installer to set it must set it in HappyView directly.

## 0.5.0

### Minor Changes

- [#86](https://github.com/hypercerts-org/api/pull/86) [`7c0da77`](https://github.com/hypercerts-org/api/commit/7c0da77775c69c4285a92983c6a15cf66c4bff81) Thanks [@Kzoeps](https://github.com/Kzoeps)! - Query definitions now state what the API already does: `limit` defaults to 25 and `sortDirection` to `desc`, `getLocation` documents its `InvalidRequest` error, and `indexedAt` on location and evaluation results can be null.

  Client type changes (no wire change):
  - `indexedAt` on `locationView` and `evaluationView` is now `string | null`; handle null if you read it.
  - On list endpoints with new defaults, `$Params` now describes parsed params, so `limit` and `sortDirection` are required there. `client.call(..., {})` still compiles. If you annotate request objects with `$Params` and omit those keys, use `l.InferInput<typeof $params>` instead.

## 0.4.1

### Patch Changes

- [#76](https://github.com/hypercerts-org/api/pull/76) [`619c9ee`](https://github.com/hypercerts-org/api/commit/619c9eeee336dc1d2c03294847298d3e27e9459b) Thanks [@Kzoeps](https://github.com/Kzoeps)! - `app.certified.actor.searchOrganizations` now also searches an organization's legal name. Organizations without a profile can now be found by legal name; before, they never appeared in search results.

## 0.4.0

### Minor Changes

- [#73](https://github.com/hypercerts-org/api/pull/73) [`3090a34`](https://github.com/hypercerts-org/api/commit/3090a34da204a95917daee1cdd7f5b0d5abbad3b) Thanks [@Kzoeps](https://github.com/Kzoeps)! - Evaluation evaluators now have one simple shape: a `did`, plus `profile` and `organization` when they were found. The `hydrationStatus` field is gone and missing values are left out instead of `null`. Only the first 100 evaluators in a response are looked up; later ones carry just the `did`. This also fixes `listEvaluations` and `getEvaluation` failing response validation when evaluators were present.

## 0.3.1

### Patch Changes

- [#69](https://github.com/hypercerts-org/api/pull/69) [`b4eedff`](https://github.com/hypercerts-org/api/commit/b4eedff0b6ffb3ce74edf460a39393497c1bd221) Thanks [@Kzoeps](https://github.com/Kzoeps)! - Batch queries now accept 100 typical record links in one request.

  The limit on the encoded request URL path and query for `getFollows`, `getEntityFollows`, `getFollowerCounts` and `getCommentCounts` rises from 7,000 to 16,384 bytes. `getReactionCounts` and `getActorReactions` now enforce the same limit. Requests over the limit are still rejected with an `InvalidRequest` message, returned as HTTP 500 by the current HappyView release.

- [#70](https://github.com/hypercerts-org/api/pull/70) [`2e8f9fc`](https://github.com/hypercerts-org/api/commit/2e8f9fc8d44997a9aecdb2cd3c671cdc1203599d) Thanks [@Kzoeps](https://github.com/Kzoeps)! - Follower counts and follow lists no longer include old project follows saved as account follows.

  Some apps followed a project by saving an account follow whose `via` points to the followed organization's own collection. Those records are now ignored by `getFollow`, `getFollows`, `listActorFollowers`, `listActorFollowing`, `getFollowerCounts` and `listRecentFollows`, so organization follower counts may drop. Follows with any other `via` (a starter pack, a list, or another account's collection) are unchanged, and nothing is deleted.

## 0.3.0

### Minor Changes

- [#63](https://github.com/hypercerts-org/api/pull/63) [`102293a`](https://github.com/hypercerts-org/api/commit/102293a9dcf86026e38f71356951bada7bd7bf76) Thanks [@Kzoeps](https://github.com/Kzoeps)! - Organization queries (`getOrganization`, `getOrganizations`, `listOrganizations`, `searchOrganizations`) now return each organization's location record in `location` (the resolved view of the strong reference at `organization.record.location`, which is unchanged), so you no longer need a second `getLocation` call. It is the location record exactly as stored, or `null` when the organization has no location or the record is not indexed.

## 0.2.0

### Minor Changes

- [#57](https://github.com/hypercerts-org/api/pull/57) [`3848180`](https://github.com/hypercerts-org/api/commit/384818048e536f72a7e74f83d06aa44b2dafe8ba) Thanks [@Kzoeps](https://github.com/Kzoeps)! - - `app.certified.badge.listBadgeAwards` accepts `includeTotal`. When it is `true`, the output includes `totalCount`: the number of award records matching all filters, before cursor and limit, not deduplicated. It is also returned on empty pages.

- [#54](https://github.com/hypercerts-org/api/pull/54) [`97c2d98`](https://github.com/hypercerts-org/api/commit/97c2d989e1ac5dcda17bd0b3399e0860135bf639) Thanks [@Kzoeps](https://github.com/Kzoeps)! - Add `org.hypercerts.context.getCommentCounts`, which returns comment counts for up to 100 subject records in one call.

  `getEntityFollows` and `getActorReactions` now reject subject URIs whose DID has a malformed `%` escape, as `getReactionCounts` already did, instead of returning null for them.

- [#58](https://github.com/hypercerts-org/api/pull/58) [`45137f2`](https://github.com/hypercerts-org/api/commit/45137f271c07db3ca20ad06d051f66d0d1178033) Thanks [@Kzoeps](https://github.com/Kzoeps)! - Add `app.certified.graph.getFollowerCounts`, which returns follower counts for up to 100 account DIDs and entity AT-URIs in one call.

## 0.1.0

### Minor Changes

- [#48](https://github.com/hypercerts-org/api/pull/48) [`ffa08d7`](https://github.com/hypercerts-org/api/commit/ffa08d73b6118b269a1307b39a49da97b82a6604) Thanks [@kristoferlund](https://github.com/kristoferlund)! - First release of `@hypercerts-org/api`: TypeScript query definitions and types for the Hypercerts API, for use with the [`@atproto/lex`](https://www.npmjs.com/package/@atproto/lex) client. Every query is at its NSID path (`api.call(org.hypercerts.claim.getActivity, { uri })`), with typed parameters and views. The records in those views are the schemas of `@hypercerts-org/lexicon` 2.0, so a record type is the same in both packages. Install it with its peer dependencies, `@hypercerts-org/lexicon` ^2.0.0 and `@atproto/lex` ^0.4.2.
