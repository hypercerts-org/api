# @hypercerts-org/happyview-modules

## 0.10.1

### Patch Changes

- [#181](https://github.com/hypercerts-org/api/pull/181) [`1ed2732`](https://github.com/hypercerts-org/api/commit/1ed273240963e979a98d06ff06b2c0bf1d7250ef) Thanks [@kristoferlund](https://github.com/kristoferlund)! - Activities whose contributors name their own `$type` no longer fail response validation. The API copied that `$type` into its own `contributors` entries, where typed clients expect a different one, so one such activity made a whole page of results fail. The items of `listCollectionItems` had the same problem. The original `record` is returned unchanged.

## 0.10.0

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

- [#137](https://github.com/hypercerts-org/api/pull/137) [`096aa55`](https://github.com/hypercerts-org/api/commit/096aa557789abfbc8c4300e48851f702d7dd6ea1) Thanks [@kristoferlund](https://github.com/kristoferlund)! - Resolve mutable strong-reference projections by AT-URI while preserving each reference's original pinned CID beside the resolved `record.cid`.
  - `org.hypercerts.collection.listCollectionItems` now returns the current indexed activity, collection summary or feature at `itemIdentifier.uri` instead of `record: null` after an item is edited.
  - Collection `location` and `tags` projections (`getCollection`, `listCollections`, `searchCollections`) now match by AT-URI, matching how actor organization locations already resolve.
  - Activity `contributorInformation` hydration (`getActivity`, `listActivities`, `searchActivities`) and `contributors` / `involvedActors` filtering now match contributor-information records by AT-URI.

  Callers that need strict version verification can still compare the reference's `cid` against the resolved record's `cid`. Badge award definition and recipient-response projections continue to require exact CID matches.

- [#155](https://github.com/hypercerts-org/api/pull/155) [`fa3b773`](https://github.com/hypercerts-org/api/commit/fa3b773ff6c1dff3f1156d6c42803e0a20a9f401) Thanks [@kristoferlund](https://github.com/kristoferlund)! - Add `app.certified.actor.searchActors`, which finds people and organizations by name in one call: a profile's `displayName` or an organization's `legalName` (not descriptions, handles or DIDs). It returns one `actorView` per account, even when both names match, including organizations without a profile. Views are built as `getActors` builds them, so `handle` is omitted. The endpoint follows the search conventions: a required, trimmed, literal and case-insensitive `search`, `sortBy=createdAt` (the earlier of the account's profile and organization records) or `relevance` (the better of the two names), `sortDirection`, `limit`, `cursor`, and an opt-in `includeTotal` that counts accounts. Filter by `actors`, `hasOrganizationRecord` and `excludeUnlisted`. Known gaps, stated in the Lexicon: no accent folding, no Turkish dotless i, and a `+` in the query string is a literal plus. `@hypercerts-org/api` adds the generated query definitions and types.

- [#129](https://github.com/hypercerts-org/api/pull/129) [`0ede95d`](https://github.com/hypercerts-org/api/commit/0ede95d0384add6edbe60b9b0e2f16f91de2a671) Thanks [@kristoferlund](https://github.com/kristoferlund)! - `searchActivities` and `searchCollections` now also match text in inline long descriptions (`description.value`). Searches use the same case-insensitive literal substring matching as titles and short descriptions. Leaflet documents and external descriptions are excluded.

- [#140](https://github.com/hypercerts-org/api/pull/140) [`c5faae8`](https://github.com/hypercerts-org/api/commit/c5faae87a03b48a06570048ce3b9f73fd22a78ef) Thanks [@kristoferlund](https://github.com/kristoferlund)! - The five search endpoints (`searchProfiles`, `searchOrganizations`, `searchActivities`, `searchCollections` and `searchBadgeDefinitions`) accept `sortBy=relevance`. Results are ranked across all pages: a name equal to the search term first, then names starting with it, names with a word starting with it, names containing it, and finally matches in other fields such as the description. Ties keep newest-first order (or oldest-first with `sortDirection=asc`). Organizations rank by the better of their legal name and profile display name. Relevance cursors are bound to `sortBy`. The default, `sortBy=createdAt`, returns the same results as before.

- [#154](https://github.com/hypercerts-org/api/pull/154) [`1217f81`](https://github.com/hypercerts-org/api/commit/1217f81aa61e667b8af00fbedfa6b4e22e91fffb) Thanks [@kristoferlund](https://github.com/kristoferlund)! - You can now count search results. Pass `includeTotal=true` to `searchActivities`, `searchCollections`, `searchBadgeDefinitions`, `searchProfiles` or `searchOrganizations` for a `totalCount` of the visible records matching the search term and every filter, before cursor and limit and also on an empty page, with `sortBy=createdAt` or `sortBy=relevance`. Without the flag, or with `false`, responses are unchanged; previously the searches rejected the parameter. The five search Lexicons now describe `search`, `sortDirection`, `limit`, `cursor` and the output `cursor` with the same wording, and `searchProfiles` and `searchOrganizations` state why they filter accounts by `actors` instead of `authors` and `uris`. The search conventions are documented in `CONTRIBUTING.md` under "Search endpoints".

### Patch Changes

- [#152](https://github.com/hypercerts-org/api/pull/152) [`fcb23a8`](https://github.com/hypercerts-org/api/commit/fcb23a842be65f06b91b41dbf2082c2196fe154c) Thanks [@kristoferlund](https://github.com/kristoferlund)! - The `contributors` and `involvedActors` filters of `listActivities` and `searchActivities` now find activities through PostgreSQL indexes instead of reading every activity and its contributors, for one DID or up to 100. Inline identities, AT-URI identities in a requested account and linked contributor-information records still match as before. The record validator's `migrate` adds three SQL functions and builds the indexes on its next deploy, concurrently, so HappyView keeps writing; on a large existing database that deploy's migrate step takes longer. Run that `migrate` before installing this version: these two filters call the functions, so without them requests using the filters fail, even with `HYPERCERTS_HIDE_INVALID_RECORDS` set to `false`. With `HYPERCERTS_VALIDATION_DATABASE_URL` set, `install:api` now refuses to install until they exist. Results, totals, query parameters and the cursor format are unchanged.

- [#141](https://github.com/hypercerts-org/api/pull/141) [`e1c4e6d`](https://github.com/hypercerts-org/api/commit/e1c4e6dbf0d53c64a47ac49a36ba18d39f158d1d) Thanks [@kristoferlund](https://github.com/kristoferlund)! - Shared query parameters are described the same way on every endpoint: `includeTotal`, `uris`, `authors` and `hasOrganizationRecord` now use one wording each, with an added sentence only where an endpoint differs. Queries that enforce the shared 8,192-character cursor limit now declare it. `listVocabTags` and `listRecentFollows` keep their own cursor formats without that limit. `listReceipts`, `listLocations` and `listAttachments` validate `uris` with the same parser as the other lists, so an invalid value gets the same error message everywhere. Results are unchanged.

- [#150](https://github.com/hypercerts-org/api/pull/150) [`7fdf11d`](https://github.com/hypercerts-org/api/commit/7fdf11de1c5d7b0908613e980471bfd4e992feea) Thanks [@kristoferlund](https://github.com/kristoferlund)! - The `itemUris` and `tagUris` filters of `listCollections` and `searchCollections` now find collections through PostgreSQL indexes on their `items` and `tags` arrays instead of reading every collection, for one value or up to 100. `tagUris` still requires every supplied tag. The record validator's `migrate` builds the two indexes on its next deploy, concurrently, so HappyView keeps writing; on a large existing database that deploy's migrate step takes longer. Results, totals, query parameters and the cursor format are unchanged.

- [#149](https://github.com/hypercerts-org/api/pull/149) [`3eb1a5d`](https://github.com/hypercerts-org/api/commit/3eb1a5da93a8005dfe3589aa8a251ffd015300e8) Thanks [@kristoferlund](https://github.com/kristoferlund)! - The `subjects` filter of `listAttachments` and `listMeasurements` now finds records through PostgreSQL indexes on their `subjects` arrays instead of reading every attachment or measurement, for one subject or up to 100. The record validator's `migrate` builds the two indexes on its next deploy, concurrently, so HappyView keeps writing; on a large existing database that deploy's migrate step takes longer. Results, totals, query parameters and the cursor format are unchanged.

- [#148](https://github.com/hypercerts-org/api/pull/148) [`f6148fd`](https://github.com/hypercerts-org/api/commit/f6148fd1cad4934619bb5debcc434d92e51d5d0f) Thanks [@kristoferlund](https://github.com/kristoferlund)! - The `subjects` filter of `listEvaluations` and `listAcknowledgements` now finds records by their subject through PostgreSQL indexes instead of reading every evaluation or acknowledgement. The record validator's `migrate` builds the two indexes on its next deploy, concurrently, so HappyView keeps writing; on a large existing database that deploy's migrate step takes longer. Results, query parameters and the cursor format are unchanged.

- [#151](https://github.com/hypercerts-org/api/pull/151) [`677fc33`](https://github.com/hypercerts-org/api/commit/677fc33aec7f90c679ad67c8359f40f6a192ae37) Thanks [@kristoferlund](https://github.com/kristoferlund)! - The `evaluators` filter of `listEvaluations` now finds evaluations through a PostgreSQL index on their `evaluators` array instead of reading every evaluation, for one evaluator DID or up to 100. The record validator's `migrate` builds the index on its next deploy, concurrently, so HappyView keeps writing; on a large existing database that deploy's migrate step takes longer. Results, totals, query parameters and the cursor format are unchanged.

- [#145](https://github.com/hypercerts-org/api/pull/145) [`f6f8f91`](https://github.com/hypercerts-org/api/commit/f6f8f91132913a7a096e35553313a5d778aaf8d4) Thanks [@kristoferlund](https://github.com/kristoferlund)! - `listActorFollowers`, `listEntityFollowers` and `getFollowerCounts` now find follows by their subject through PostgreSQL indexes instead of reading every follow record. The record validator's `migrate` builds the two indexes on its next deploy, concurrently, so HappyView keeps writing; on a large existing database that deploy's migrate step takes longer. Results, query parameters and the cursor format are unchanged.

- [#133](https://github.com/hypercerts-org/api/pull/133) [`8b9ccb5`](https://github.com/hypercerts-org/api/commit/8b9ccb51c4bf277b5938b649928ef75eb3b7177c) Thanks [@kristoferlund](https://github.com/kristoferlund)! - Badge subject, definition and response lookups and funding receipt filters can now use PostgreSQL indexes. The record validator's `migrate` builds them on its next deploy, concurrently, so HappyView keeps writing; on a large existing database that deploy's migrate step takes longer. The query parameters, results and cursor format are unchanged.

- [#143](https://github.com/hypercerts-org/api/pull/143) [`136e260`](https://github.com/hypercerts-org/api/commit/136e260d848b750638049d1a16aaae6719f8e711) Thanks [@kristoferlund](https://github.com/kristoferlund)! - Every query now writes the endpoint's fixed collection names into the SQL instead of binding them, so PostgreSQL can use a partial index on a collection even when it reuses a prepared statement's generic plan. Request values stay bound. Results, query parameters and the cursor format are unchanged.

- [#164](https://github.com/hypercerts-org/api/pull/164) [`2776541`](https://github.com/hypercerts-org/api/commit/2776541f0fe117678fb07deca1065cadc8099471) Thanks [@kristoferlund](https://github.com/kristoferlund)! - `sortBy=relevance` now preserves punctuation when ranking word prefixes on all six searches. For example, a search for `green.org` ranks `Evergreen.org` ahead of `Green-Org` when only the latter's description contains `green.org`. The set of matches and the default chronological order are unchanged.

- [#147](https://github.com/hypercerts-org/api/pull/147) [`b08273c`](https://github.com/hypercerts-org/api/commit/b08273c802620c349abfd204816112b4f535e925) Thanks [@kristoferlund](https://github.com/kristoferlund)! - `searchProfiles`, `searchOrganizations` and `searchBadgeDefinitions` now use PostgreSQL trigram indexes for literal substring searches with at least three consecutive letters or digits, as `searchActivities` and `searchCollections` do. `searchOrganizations` uses the index for legal names and checks each organization's own profile, so terms common among personal profiles stay as fast as before. Shorter terms read each candidate record once instead of several times. A term in almost every name can take somewhat longer than before, as for activities and collections. The record validator's `migrate` builds the three indexes on its next deploy, concurrently, so HappyView keeps writing; on a large existing database that deploy's migrate step takes longer. Results, query parameters and the cursor format are unchanged.

- [#144](https://github.com/hypercerts-org/api/pull/144) [`525a175`](https://github.com/hypercerts-org/api/commit/525a175fa0edc6b00b650c2ec4bede2845eaf994) Thanks [@kristoferlund](https://github.com/kristoferlund)! - Every list now parses each candidate record's JSON once per query instead of once for every field it reads: the standard record lists and searches, `listActivities`, `listCollections`, `listReceipts`, `listBadgeAwards`, follows, likes, reposts and recent follows. `listBadgeAwards` also joins the badge definition and recipient response to the returned page only, unless a `badgeTypes` or `responses` filter needs them earlier. Results, query parameters and the cursor format are unchanged.

- [#146](https://github.com/hypercerts-org/api/pull/146) [`c4598b0`](https://github.com/hypercerts-org/api/commit/c4598b056318cef5c3716d050337c4710f51b594) Thanks [@kristoferlund](https://github.com/kristoferlund)! - `getLikes` and `getReposts` now find reactions by their subject through PostgreSQL indexes instead of reading every like or repost record. The record validator's `migrate` builds the two indexes on its next deploy, concurrently, so HappyView keeps writing; on a large existing database that deploy's migrate step takes longer. Results, query parameters and the cursor format are unchanged.

- [#168](https://github.com/hypercerts-org/api/pull/168) [`5889942`](https://github.com/hypercerts-org/api/commit/5889942025644edbb397ace5ef14873aa4a72377) Thanks [@kristoferlund](https://github.com/kristoferlund)! - Chronological list pages without a filter no longer sort the whole collection: they read `limit + 1` entries from the `hc_record_sort` index, which the record validator's migrations 012 and 013 add. Pages filtered by record URIs, author, a JSON field or a search keep their current path. Results, totals, query parameters and the cursor format are unchanged. Run the record validator's `migrate` before installing this version: these pages call `hc_record_sort_at` and require a valid `hc_record_sort` index, so without them they fail or regress. With `HYPERCERTS_VALIDATION_DATABASE_URL` set, `install:api` now refuses to install until both exist and the index is valid.

- [#134](https://github.com/hypercerts-org/api/pull/134) [`3ab6117`](https://github.com/hypercerts-org/api/commit/3ab6117e5bd5ab03c0f0570b1ed58fa2348b2d9b) Thanks [@kristoferlund](https://github.com/kristoferlund)! - `searchActivities` and `searchCollections` use a PostgreSQL trigram index for literal substring searches with at least three consecutive letters or digits. The record validator's `migrate` enables `pg_trgm` and builds the index on its next deploy, concurrently, so HappyView keeps writing. Search results are unchanged.

- [#167](https://github.com/hypercerts-org/api/pull/167) [`e4561a8`](https://github.com/hypercerts-org/api/commit/e4561a85f29fda4aa1c273d2437ede21e847462b) Thanks [@kristoferlund](https://github.com/kristoferlund)! - The six searches trim the `search` term in linear time; a term with a long run of inner whitespace no longer costs seconds of CPU. Results are unchanged. `listEntityFollowing` filters follows whose subject is not a record AT-URI in SQL on every request, and stops after three page queries if rows it cannot list still come back, returning a cursor that resumes after them.

- [#159](https://github.com/hypercerts-org/api/pull/159) [`81dcf5c`](https://github.com/hypercerts-org/api/commit/81dcf5c3030f56a096530bb7e937a132c90f7333) Thanks [@Kzoeps](https://github.com/Kzoeps)! - `getBadgeAward` and `listBadgeAwards` now resolve an award's badge definition by AT-URI using the current indexed version, so awards made before a definition was edited keep their `badge` and still match the `badgeTypes` filter. Recipient response lookups still require the exact award version.

## 0.9.0

### Minor Changes

- [#122](https://github.com/hypercerts-org/api/pull/122) [`2381f0d`](https://github.com/hypercerts-org/api/commit/2381f0d4e4ff50581af264afd24d727a73934fd6) Thanks [@Kzoeps](https://github.com/Kzoeps)! - Records that fail their Lexicon are now left out of every API response, as if they were never indexed. Lookups of such a record return `RecordNotFound`, and lists, totals and counts skip it. Run the record validator's migrations on HappyView's database before installing: if you set `HYPERCERTS_VALIDATION_DATABASE_URL` (a read-only database URL), the installer checks for `hc_validation.invalid_records` and refuses to install without it; without the URL it only warns. To keep returning invalid records, set the HappyView script variable `HYPERCERTS_HIDE_INVALID_RECORDS` to `false`.

### Patch Changes

- [#107](https://github.com/hypercerts-org/api/pull/107) [`00f4ad5`](https://github.com/hypercerts-org/api/commit/00f4ad5b8a4bb3655e2216bf64b769f90c4b281e) Thanks [@Kzoeps](https://github.com/Kzoeps)! - `listFeatures` now documents the same 8192-character cursor limit as the other list endpoints (it said 32768). Cursors the API returns are far shorter, so paging is unaffected.

- [#107](https://github.com/hypercerts-org/api/pull/107) [`4724dfa`](https://github.com/hypercerts-org/api/commit/4724dfa37984cd83faacb9e572d9a33b4e156cc9) Thanks [@Kzoeps](https://github.com/Kzoeps)! - List endpoints now check paging cursors and repeated parameters the same way everywhere. A cursor that is empty or longer than 8192 characters is rejected with `cursor is malformed`; cursors the API returns are always shorter, so normal paging is unaffected. Repeated filters such as `authors` that arrive in an unexpected shape now fail with `<name> must use repeated query values` on every endpoint; HappyView already rejects those spellings before this check, so requests behave as before.

## 0.8.0

### Minor Changes

- [#103](https://github.com/hypercerts-org/api/pull/103) [`f1cf4ab`](https://github.com/hypercerts-org/api/commit/f1cf4abf4853d3a12862c3c1cfaf05fded7df375) Thanks [@Kzoeps](https://github.com/Kzoeps)! - Look up indexed actor profiles, organizations, and primary locations by DID with `app.certified.actor.getActor` and `getActors`. Batch results keep input order and duplicates. `getActor` makes one best-effort handle lookup and includes the handle when it succeeds; `getActors` makes no resolver calls and omits handles. Existing organization responses are unchanged.

- [#98](https://github.com/hypercerts-org/api/pull/98) [`0e95364`](https://github.com/hypercerts-org/api/commit/0e9536487a17ea771d20bb68319892bb90be596f) Thanks [@Kzoeps](https://github.com/Kzoeps)! - Activity and collection lists can optionally return an exact total for records matching the supplied filters. Set `includeTotal=true` to receive `totalCount`, counted before cursor and page limit, including on empty pages.

- [#101](https://github.com/hypercerts-org/api/pull/101) [`2e8600f`](https://github.com/hypercerts-org/api/commit/2e8600f4986ad6cc72b1873aa1e3eaf7604e23db) Thanks [@Kzoeps](https://github.com/Kzoeps)! - Set `includeTotal=true` on `org.hypercerts.funding.listReceipts` to get `totalCount`: the number of matching indexed receipts before pagination, even on an empty page. Omit the flag or set it to `false` to skip counting.

- [#106](https://github.com/hypercerts-org/api/pull/106) [`34003e2`](https://github.com/hypercerts-org/api/commit/34003e299bbb6661d0830d8abd5f7ccb86531043) Thanks [@Kzoeps](https://github.com/Kzoeps)! - `app.certified.actor.getProfile` now resolves handles through `https://slingshot.microcosm.blue` when the HappyView script variable `HYPERCERTS_HANDLE_RESOLVER_URL` is unset. A valid value still overrides it; an invalid value still fails with `HandleResolverConfigError`. `pnpm install:api` no longer prompts for, reads or creates that variable, so it does not need `script-variables:*` permissions; existing values are kept. Operators who relied on the installer to set it must set it in HappyView directly.

### Patch Changes

- [#104](https://github.com/hypercerts-org/api/pull/104) [`41083bb`](https://github.com/hypercerts-org/api/commit/41083bbeda5d412350e9412e2ad10602453377ab) Thanks [@Kzoeps](https://github.com/Kzoeps)! - Record subject AT-URIs in `getCommentCounts`, `getReactionCounts`, `getFollowerCounts`, `getEntityFollows` and `getActorReactions` now use the same DID check as other queries. A DID with an opaque percent sequence such as `%GG` is accepted instead of rejected.

## 0.7.2

### Patch Changes

- [#86](https://github.com/hypercerts-org/api/pull/86) [`7c0da77`](https://github.com/hypercerts-org/api/commit/7c0da77775c69c4285a92983c6a15cf66c4bff81) Thanks [@Kzoeps](https://github.com/Kzoeps)! - Query definitions now state what the API already does: `limit` defaults to 25 and `sortDirection` to `desc`, `getLocation` documents its `InvalidRequest` error, and `indexedAt` on location and evaluation results can be null.

  Client type changes (no wire change):
  - `indexedAt` on `locationView` and `evaluationView` is now `string | null`; handle null if you read it.
  - On list endpoints with new defaults, `$Params` now describes parsed params, so `limit` and `sortDirection` are required there. `client.call(..., {})` still compiles. If you annotate request objects with `$Params` and omit those keys, use `l.InferInput<typeof $params>` instead.

- [#91](https://github.com/hypercerts-org/api/pull/91) [`99f4e8f`](https://github.com/hypercerts-org/api/commit/99f4e8f2646fc353163377692e5b7f4b286716cf) Thanks [@Kzoeps](https://github.com/Kzoeps)! - A list request whose `cursor` or `before` timestamp is in year 0000 now returns an `InvalidRequest` error. Several endpoints used to answer it with an HTTP 500. `listVocabTags` now reports this as "cursor is malformed".

## 0.7.1

### Patch Changes

- [#82](https://github.com/hypercerts-org/api/pull/82) [`410d2cf`](https://github.com/hypercerts-org/api/commit/410d2cf577fef2335065bb1b33cfb737767ab570) Thanks [@Kzoeps](https://github.com/Kzoeps)! - `getReactionCounts`, `getCommentCounts` and `getFollowerCounts` (for entity subjects) now look counts up in HappyView's record-reference table instead of scanning every like, repost, comment or follow, so they stay fast as those collections grow. Responses and errors are unchanged. Counts are only as complete as that table: a record whose references were never written is not counted, so check the table is complete before deploying.

## 0.7.0

### Minor Changes

- [#76](https://github.com/hypercerts-org/api/pull/76) [`619c9ee`](https://github.com/hypercerts-org/api/commit/619c9eeee336dc1d2c03294847298d3e27e9459b) Thanks [@Kzoeps](https://github.com/Kzoeps)! - `app.certified.actor.searchOrganizations` now also searches an organization's legal name. Organizations without a profile can now be found by legal name; before, they never appeared in search results.

## 0.6.0

### Minor Changes

- [#73](https://github.com/hypercerts-org/api/pull/73) [`3090a34`](https://github.com/hypercerts-org/api/commit/3090a34da204a95917daee1cdd7f5b0d5abbad3b) Thanks [@Kzoeps](https://github.com/Kzoeps)! - Evaluation evaluators now have one simple shape: a `did`, plus `profile` and `organization` when they were found. The `hydrationStatus` field is gone and missing values are left out instead of `null`. Only the first 100 evaluators in a response are looked up; later ones carry just the `did`. This also fixes `listEvaluations` and `getEvaluation` failing response validation when evaluators were present.

## 0.5.1

### Patch Changes

- [#69](https://github.com/hypercerts-org/api/pull/69) [`b4eedff`](https://github.com/hypercerts-org/api/commit/b4eedff0b6ffb3ce74edf460a39393497c1bd221) Thanks [@Kzoeps](https://github.com/Kzoeps)! - Batch queries now accept 100 typical record links in one request.

  The limit on the encoded request URL path and query for `getFollows`, `getEntityFollows`, `getFollowerCounts` and `getCommentCounts` rises from 7,000 to 16,384 bytes. `getReactionCounts` and `getActorReactions` now enforce the same limit. Requests over the limit are still rejected with an `InvalidRequest` message, returned as HTTP 500 by the current HappyView release.

- [#70](https://github.com/hypercerts-org/api/pull/70) [`2e8f9fc`](https://github.com/hypercerts-org/api/commit/2e8f9fc8d44997a9aecdb2cd3c671cdc1203599d) Thanks [@Kzoeps](https://github.com/Kzoeps)! - Follower counts and follow lists no longer include old project follows saved as account follows.

  Some apps followed a project by saving an account follow whose `via` points to the followed organization's own collection. Those records are now ignored by `getFollow`, `getFollows`, `listActorFollowers`, `listActorFollowing`, `getFollowerCounts` and `listRecentFollows`, so organization follower counts may drop. Follows with any other `via` (a starter pack, a list, or another account's collection) are unchanged, and nothing is deleted.

## 0.5.0

### Minor Changes

- [#63](https://github.com/hypercerts-org/api/pull/63) [`102293a`](https://github.com/hypercerts-org/api/commit/102293a9dcf86026e38f71356951bada7bd7bf76) Thanks [@Kzoeps](https://github.com/Kzoeps)! - Organization queries (`getOrganization`, `getOrganizations`, `listOrganizations`, `searchOrganizations`) now return each organization's location record in `location` (the resolved view of the strong reference at `organization.record.location`, which is unchanged), so you no longer need a second `getLocation` call. It is the location record exactly as stored, or `null` when the organization has no location or the record is not indexed.

## 0.4.0

### Minor Changes

- [#57](https://github.com/hypercerts-org/api/pull/57) [`3848180`](https://github.com/hypercerts-org/api/commit/384818048e536f72a7e74f83d06aa44b2dafe8ba) Thanks [@Kzoeps](https://github.com/Kzoeps)! - - `app.certified.badge.listBadgeAwards` accepts `includeTotal`. When it is `true`, the output includes `totalCount`: the number of award records matching all filters, before cursor and limit, not deduplicated. It is also returned on empty pages.

- [#54](https://github.com/hypercerts-org/api/pull/54) [`97c2d98`](https://github.com/hypercerts-org/api/commit/97c2d989e1ac5dcda17bd0b3399e0860135bf639) Thanks [@Kzoeps](https://github.com/Kzoeps)! - Add `org.hypercerts.context.getCommentCounts`, which returns comment counts for up to 100 subject records in one call.

  `getEntityFollows` and `getActorReactions` now reject subject URIs whose DID has a malformed `%` escape, as `getReactionCounts` already did, instead of returning null for them.

- [#58](https://github.com/hypercerts-org/api/pull/58) [`45137f2`](https://github.com/hypercerts-org/api/commit/45137f271c07db3ca20ad06d051f66d0d1178033) Thanks [@Kzoeps](https://github.com/Kzoeps)! - Add `app.certified.graph.getFollowerCounts`, which returns follower counts for up to 100 account DIDs and entity AT-URIs in one call.

### Patch Changes

- [#51](https://github.com/hypercerts-org/api/pull/51) [`53cfff5`](https://github.com/hypercerts-org/api/commit/53cfff59afc0fb0a32f7e081b187e3b0d55a0084) Thanks [@holkexyz](https://github.com/holkexyz)! - License: the bundle is now licensed under either MIT or Apache-2.0, at your option. It was MIT only; earlier releases stay MIT.

## 0.3.0

### Minor Changes

- [#43](https://github.com/hypercerts-org/api/pull/43) [`9328ee5`](https://github.com/hypercerts-org/api/commit/9328ee568c369eefba41976ccf533790c4c90805) Thanks [@Kzoeps](https://github.com/Kzoeps)! - Add `app.certified.feed.getActorReactions` to return an actor's indexed likes and reposts for up to 100 subject records in one request, preserving request order and duplicates.

- [#42](https://github.com/hypercerts-org/api/pull/42) [`3ad86a8`](https://github.com/hypercerts-org/api/commit/3ad86a8691736d03e647673a285469a59db7c45f) Thanks [@Kzoeps](https://github.com/Kzoeps)! - Clients can check multiple actor or entity follow relationships in one request. The new batch queries return one explicitly keyed result for each supplied target, preserving request order and duplicates; null means no indexed relationship, while lookup failures remain errors.

- [#40](https://github.com/hypercerts-org/api/pull/40) [`51b2ed2`](https://github.com/hypercerts-org/api/commit/51b2ed29d5a91b38879cc79f7ba7d209da3166a3) Thanks [@Kzoeps](https://github.com/Kzoeps)! - Add a public query that returns like and repost counts for up to 100 subject records at a time.

- [#41](https://github.com/hypercerts-org/api/pull/41) [`98825dd`](https://github.com/hypercerts-org/api/commit/98825dd56d6eed734d96aa64e25c6bcdf3fb825a) Thanks [@Kzoeps](https://github.com/Kzoeps)! - Entity follower results now include `totalCount`, the number of distinct actor–entity relationships before pagination. The count is also returned when a page has no followers.

- [#46](https://github.com/hypercerts-org/api/pull/46) [`b6ae142`](https://github.com/hypercerts-org/api/commit/b6ae142e3ca66f8d16e599065f794782d400c8ec) Thanks [@kristoferlund](https://github.com/kristoferlund)! - Validate records against `@hypercerts-org/lexicon` 1.6.0 (was 1.5.0). Records may now carry the optional `langs` field and `app.certified.signature.defs#createdVia` signatures, and funding receipts may omit `amount` and `currency`. Records using these are accepted and served unchanged; no record that validated before is rejected. Operators must reinstall the bundle for the running indexer to use the new Lexicons.

### Patch Changes

- [#45](https://github.com/hypercerts-org/api/pull/45) [`8e080e4`](https://github.com/hypercerts-org/api/commit/8e080e4b9f09ebb3ee8d33df6fffc58e05beec58) Thanks [@kristoferlund](https://github.com/kristoferlund)! - Rename the package from `@hypercerts-org/hypercerts-api` to `@hypercerts-org/happyview-modules`, and its directory from `api/` to `happyview-modules/`, so the name says what it is and `@hypercerts-org/api` is free for the TypeScript package. Release tags from this release on are `@hypercerts-org/happyview-modules@X.Y.Z`; earlier releases keep their `@hypercerts-org/hypercerts-api@X.Y.Z` tags. The installer is run from `happyview-modules/` instead of `api/`; the modules themselves are unchanged.

## 0.2.0

### Minor Changes

- [#37](https://github.com/hypercerts-org/api/pull/37) [`a80279d`](https://github.com/hypercerts-org/api/commit/a80279d17fee926425ab18337c75a0eac160763f) Thanks [@Kzoeps](https://github.com/Kzoeps)! - Add public queries for actors who liked or reposted a record and for an actor's own likes and reposts. Subject queries include distinct-actor totals; all four queries support bounded pagination.

### Patch Changes

- [#33](https://github.com/hypercerts-org/api/pull/33) [`9184a3c`](https://github.com/hypercerts-org/api/commit/9184a3c1999156097379c7d40d951846ba6140d1) Thanks [@Kzoeps](https://github.com/Kzoeps)! - Activity responses now tolerate legacy contributor URI strings without failing hydration. The original activity record is preserved, while those strings are omitted from the hydrated `contributors` projection.

- [#34](https://github.com/hypercerts-org/api/pull/34) [`57728aa`](https://github.com/hypercerts-org/api/commit/57728aae26a8585483dd935d46cc3384aa77d6d6) Thanks [@Kzoeps](https://github.com/Kzoeps)! - Badge award filters and response status lookups now recognize DID-object recipients while retaining record-subject and legacy DID matching.

- [#36](https://github.com/hypercerts-org/api/pull/36) [`c28d77a`](https://github.com/hypercerts-org/api/commit/c28d77a16004005ef0bcc0fc7db6be56da1cc88f) Thanks [@Kzoeps](https://github.com/Kzoeps)! - Query endpoints now accept DID values consistently, including percent characters that are not followed by two hexadecimal digits. EVM-link queries also accept otherwise-valid DIDs with empty colon-separated segments.

- [#28](https://github.com/hypercerts-org/api/pull/28) [`e5847ae`](https://github.com/hypercerts-org/api/commit/e5847ae9f46a611c5000ccc66f70031137c2a4a6) Thanks [@Kzoeps](https://github.com/Kzoeps)! - The installer now verifies assets after write errors and avoids false failures when a successful response body is interrupted.

- [#28](https://github.com/hypercerts-org/api/pull/28) [`93d3502`](https://github.com/hypercerts-org/api/commit/93d350213bea703de61d82b0b07ee5576f02e4e5) Thanks [@Kzoeps](https://github.com/Kzoeps)! - `pnpm install:api` now shows compact progress for asset checks and required installs while keeping its final JSON summary on stdout.

- [#38](https://github.com/hypercerts-org/api/pull/38) [`4284d24`](https://github.com/hypercerts-org/api/commit/4284d24b29cbb852db1944b604806a28e89d38e8) Thanks [@Kzoeps](https://github.com/Kzoeps)! - Evaluation lookups and lists now retain records with malformed evaluator entries. The original record is preserved, while invalid entries are omitted from the hydrated evaluator projection. Records with more than 1,000 raw evaluator entries remain outside the supported limit.

## 0.1.0

The first release provides public, read-only HappyView queries for:

- **Actors:** profiles, organizations, and actor/entity follows.
- **Hypercerts:** activities, collections and items, contributions, and contributor information.
- **Context:** evaluations, attachments, acknowledgements, and measurements.
- **Funding and badges:** receipts, badge definitions, awards, and responses.
- **Discovery:** work-scope and vocabulary tags, locations, features, and EVM links.

The bundle includes shared Lexicons, installer/build tooling, and offline checks. It is distributed as tagged source for HappyView operators—not as an npm package or automatic deployment. See `api/README.md` for endpoint details.
