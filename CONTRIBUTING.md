# Contributing

## Set up and validate

Use Node 24 (pinned in `.nvmrc`, which CI also reads) and the repository-pinned pnpm version. Unit tests and `pnpm check` also need Lua 5.4 with both `lua5.4` and `lua` on `PATH` (unit tests call each by name; if you only have one, symlink the other to it, as CI does) and `luacheck` 1.2.0 (`luarocks --lua-version=5.4 --local install luacheck 1.2.0`). From the repository root:

```sh
pnpm install --frozen-lockfile
pnpm test:unit
pnpm check
pnpm build
```

`pnpm test:unit` runs the discovered tests under `happyview-modules/tests/unit`; unit tests use local fixtures, fake process/network adapters and in-process PGlite databases, and do not contact HappyView. `pnpm check` also checks generated-source freshness, JavaScript and Lua lint, types, endpoint tests, and the `@hypercerts-org/api` package in `packages/api/`. `pnpm build` emits Lua handlers declared by the root and module manifests, builds the endpoint explorer, and builds `@hypercerts-org/api`. Shared Lua files are bundled into capability handlers rather than installed independently.

`pnpm check` also typechecks and unit-tests `packages/record-validator`. Its PostgreSQL integration test is `pnpm test:record-validator`: it needs Docker and the pinned PostgreSQL image pulled or cached (override with `RECORD_VALIDATOR_TEST_POSTGRES_IMAGE`), but no `psql` or HappyView image. See [packages/record-validator/README.md](packages/record-validator/README.md).

The list-endpoint golden (`happyview-modules/tests/unit/list-golden/`) pins the SQL, binds and outcomes of every cursor-taking query. It reads the _generated_ Lua bundles, not `lua/shared` or `lua/src`, so run `pnpm --filter @hypercerts-org/happyview-modules run build:lua` after editing those before running `pnpm test:unit`. After an intended behavior change, rebuild, then regenerate with `UPDATE_GOLDEN=1 pnpm test:unit` and review the diff.

## Standard record lists

Start with what one result represents. If each result is one current, visible record from a collection, use the conventions below. Hydrating an author or a referenced record does not change that unit. For example, `listBadgeAwards` returns awards, even when several awards have the same recipient.

| Parameter       | Contract                                                                                                                                                                                    |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `authors`       | Filter by the DID of the repository that published the record. A subject, recipient or contributor is a separate filter.                                                                    |
| `uris`          | Select the listed records by their own full, DID-based AT-URIs. Validate the collection and match independently of CID. Return each visible match once in list order. Omit missing records. |
| `limit`         | Accept 1–100 (default 25). This is a maximum; a page can be empty.                                                                                                                          |
| `cursor`        | Return an opaque continuation token. Resume with the same filters and direction, using the record URI to break timestamp ties.                                                              |
| `sortDirection` | Accept `asc` or `desc` (default). Apply the direction to both the timestamp and URI. Preserve the endpoint's timestamp fallback.                                                            |
| `includeTotal`  | Omitted or `false`: skip counting and omit `totalCount`. `true`: return the exact count of matching visible records before cursor and limit, including on an empty page.                    |

Describe a shared parameter in the query Lexicon with the same wording as the other endpoints that have it, adding a sentence only for what differs on that endpoint. Parse `uris` with `record_uri_values`, `includeTotal` with `parse_include_total` and other true/false flags with `parse_query_flag` or `parse_optional_flag`.

For `authors` and `uris`, accept up to 100 repeated, unbracketed values per parameter. Check the bound before deduplication. Match any value within a filter and require all supplied filters. For example, `listBadgeAwards` with both `uris` and `badgeUris` selects only the requested awards that reference one of the requested definitions. Several matching values must never multiply rows or inflate totals.

Keep existing contracts compatible when adding filters. `listEvmLinks` uses `actors` for owners, and `listBadgeResponses` filters by `badgeAward` rather than publisher. For account batches use `getProfiles` and `getOrganizations` by DID. Explain any exception in the query Lexicon and PR. Deduplicated relationships follow the [relationship-list conventions](#relationship-lists) and searches the [search conventions](#search-endpoints); feeds and ordered collection items have rules of their own.

Use the [shared Lua helpers](happyview-modules/lua/shared/) for parsing, visibility and pagination. See [listRights](happyview-modules/lua/src/listRights.lua) for a simple example. Apply filters before pagination and hydrate only the returned page.

Check that a full cursor walk on fixed fixtures agrees with `totalCount`. Cover tied timestamps in both directions, duplicate inputs, hidden and missing records, combined filters, and empty and past-end pages. Verify that omitting new parameters preserves existing results. Run the [local SQL benchmark](#local-sql-benchmark) against the immediate PR base. Compare ordinary and filtered pages with and without totals; for URI batches compare with equivalent individual lookups. Report ordered-row checks, [query plans](#query-plans) and before/after local SQL medians in the PR.

## Relationship lists

Eight lists return relationships rather than records: `getLikes`, `getReposts`, `getActorLikes`, `getActorReposts`, `listActorFollowers`, `listActorFollowing`, `listEntityFollowers` and `listEntityFollowing`. Each result is one relationship: a publisher and a subject, such as an account following another account or liking a record. Several records can state the same relationship, so these lists collapse them before paging.

| Rule            | Contract                                                                                                                                                                                                                                                                                                                                                     |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Unit            | One relationship per publisher DID and subject. Match subject AT-URIs independently of CID. The earliest visible record represents the relationship: earliest `createdAt` (with the endpoint's timestamp fallback), then record URI ascending. Choose it before sorting the page, whatever the direction. Account follows skip legacy project follows first. |
| `sortDirection` | Accept `asc` or `desc` (default). Sort by the representative's timestamp, then its URI, in that direction.                                                                                                                                                                                                                                                   |
| `cursor`        | Return the `{v, d, t, u}` keyset of the page's last representative. Resume with the same parameters and direction.                                                                                                                                                                                                                                           |
| `limit`         | Accept 1–100 (default 25), as for standard record lists.                                                                                                                                                                                                                                                                                                     |
| `includeTotal`  | Accept it everywhere. The total is the exact number of relationships before cursor and limit, also on an empty page. On a subject's list it equals that subject's `getFollowerCounts` or `getReactionCounts` count.                                                                                                                                          |

Totals keep their existing contracts. `getLikes` and `getReposts` always return `likeCount` and `repostCount`, and `listActorFollowers`, `listActorFollowing` and `listEntityFollowers` always return `totalCount`; they accept `includeTotal` so clients can send the same parameters to every list, and return the same response for `true`, `false` or no value. `getActorLikes`, `getActorReposts` and `listEntityFollowing` count only with `includeTotal=true`, like standard record lists. A new relationship list counts on request. The deduplicating query already ranks every matching relationship before the page, so a total costs little more than the page; measure it with the [local SQL benchmark](#local-sql-benchmark).

Relationship lists take one subject or publisher, not `uris` or `authors` batches. For many subjects, use the count and lookup endpoints (`getFollowerCounts`, `getReactionCounts`, `getFollows`, `getEntityFollows`, `getActorReactions`). Build pages with the shared helpers: `keyset_after_sql` and `next_page_cursor` in `listCursor.lua` for the cursor, `parse_include_total` and `counted_page_rows` in `includeTotal.lua` for the total, which rejects a count beyond 2^53 − 1.

Two paged lists are exceptions, stated in their query Lexicons. `listRecentFollows` is a raw feed of follow records across publishers: it keeps duplicates, sorts newest first only and has no total. `listCollectionItems` returns a collection's `items` array in the publisher's order with a position cursor, without deduplication, `sortDirection` or a total.

Check that a full cursor walk agrees with the total in both directions, and that a subject's total matches its count endpoint.

## Search endpoints

Six endpoints search by text: `searchActivities`, `searchCollections`, `searchBadgeDefinitions`, `searchProfiles`, `searchOrganizations` and `searchActors`. Each result of the first five is one current, visible record, so they follow the [standard record-list conventions](#standard-record-lists) for `limit`, `cursor`, `sortDirection` and `includeTotal`, with these rules. Each result of `searchActors` is one account, as the [account search](#account-search) below describes. A new search follows these rules too and states its own searched fields.

| Rule              | Contract                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `search`          | Required. Trim surrounding whitespace; a blank term applies no text filter. Otherwise match the whole term as one literal, case-insensitive substring: `%`, `_` and `!` have no special meaning, and a multi-word term is one phrase. There is no minimum length. A term with three consecutive ASCII letters or digits uses the [trigram indexes](happyview-modules/query-paths.md#search-index); a shorter one scans the candidates the other filters leave, parsing each once.           |
| Searched fields   | Each search states its fields in its query Lexicon and names them in one function its trigram index matches. Activities and collections: `title`, `shortDescription` and inline `description.value`. Badge definitions: `title` and `description`. Profiles: `displayName` and `description`. Organizations: `legalName`, and the account profile's `displayName` and `description`. Accounts (`searchActors`): the profile's `displayName` and the organization's `legalName`, names only. |
| `sortBy`          | `createdAt` (default) or `relevance`. `relevance` ranks each match from 5 to 1: the name equals the term, starts with it, has a word that starts with it, contains it, or another field matched. The name is `title`, `displayName` for profiles, and the better of `legalName` and the profile's `displayName` for organizations and accounts. Ties keep the `createdAt` order. A blank term ranks every result the same.                                                                  |
| `sortDirection`   | Accept `asc` or `desc` (default) for the timestamp and URI. Under `relevance` it orders ties within a rank; ranks always run from best to weakest.                                                                                                                                                                                                                                                                                                                                          |
| `cursor`          | Bound to `sortBy` and `sortDirection`: version 1 (`{v, d, t, u}`) for `createdAt`, version 2 with the rank for `relevance`. Reject a cursor from the other mode.                                                                                                                                                                                                                                                                                                                            |
| Publisher filters | Record searches take `authors` and up to 100 `uris`, as standard lists do. The account searches, `searchProfiles`, `searchOrganizations` and `searchActors`, take `actors` instead: an account has at most one `self` profile or organization record, so `actors` selects exactly the records `uris` would. Their query Lexicons state this exception.                                                                                                                                      |
| `includeTotal`    | Accept it on every search. Omitted or `false`: skip counting and omit `totalCount`. `true`: return the exact number of visible records matching the term and every filter, before cursor and limit, in either sort mode and also on an empty page. A broad term, or one too short for the trigram indexes, counts every candidate it matches; only callers that ask for a total pay that cost.                                                                                              |

Parse the term with `parse_search_term` and `sortBy` with `parse_search_sort`, both in [`searchRelevance.lua`](happyview-modules/lua/shared/searchRelevance.lua). Build the condition with `text_search_matcher` in [`textSearch.lua`](happyview-modules/lua/shared/textSearch.lua), the rank with `search_rank_for`, and the page and total with `query_record_page` in [`recordListPage.lua`](happyview-modules/lua/shared/recordListPage.lua), which counts ranked pages too. Describe `search`, `sortBy`, `sortDirection`, `cursor`, `includeTotal` and `totalCount` with the same wording as the other searches.

Some rules are deliberately left to separate issues: handle search (TECH-896 was canceled, and no issue tracks it now), accent folding, and matching every word of a multi-word term rather than one phrase (TECH-982). Until then, a client that wants all-words matching splits the term itself. Every search shares these known gaps; the `searchActors` query Lexicon states them (TECH-908), the older search Lexicons do not yet:

- No accent folding: `atolye` does not find `Atölye`.
- Lowercasing follows the database, not the language: `KADIN` does not find `Kadın` (Turkish dotless i).
- In the query string, `+` is a literal plus, not a space; send spaces as `%20` (TECH-982).
- Handles are not searched.

Check that a full cursor walk agrees with `totalCount` in both sort modes and both directions, for an indexed term, a short term, a blank term and a miss ([`search-relevance.test.js`](happyview-modules/tests/unit/tooling/search-relevance.test.js)). Check the generic plans of counted searches, and run the [local SQL benchmark](#local-sql-benchmark) for a broad and a short term with and without a total.

### Account search

`searchActors` (TECH-908) finds people and organizations by name for pickers and search boxes, in one call instead of `searchProfiles` plus `searchOrganizations`. It follows the rules above, except where one account differs from one record:

| Rule           | Contract                                                                                                                                                                                                |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Unit           | One `actorView` per DID, even when both names match. Any account with a visible profile or organization record can match, including an organization without a profile.                                  |
| Fields         | The profile's `displayName` and the organization's `legalName`. Descriptions, handles and DIDs are not searched (team decision, 2026-11-18).                                                            |
| `sortBy`       | `createdAt` orders by the earlier of the account's profile and organization records, each with the usual timestamp fallback, then the DID. `relevance` scores the better of the two names, from 5 to 2. |
| `cursor`       | The same versions as the record searches, with the account DID as the key in place of a record URI.                                                                                                     |
| Filters        | `actors` (DIDs), `hasOrganizationRecord` (true for organizations only, false for accounts without one) and `excludeUnlisted` (leave out accounts whose organization record is unlisted).                |
| `includeTotal` | `totalCount` counts accounts.                                                                                                                                                                           |
| Views          | Built through the `getActors` lookup (`lookup_actors`), with the nullable primary location. Like `getActors` it makes no handle lookups, so `handle` is omitted.                                        |

Each name half uses its trigram index from migration 006 and the two match sets are merged by DID (see [Account search](happyview-modules/query-paths.md#account-search)). [`search-actors.test.js`](happyview-modules/tests/unit/tooling/search-actors.test.js) checks each rule on PGlite, including cursor walks against `totalCount`.

## Account identifiers

An `app.certified.actor.get*` endpoint about one account takes a DID or a handle in `actor` (`format: at-identifier`): today `getActor`, `getProfile` and `getOrganization` (TECH-1063, decided 2026-12-15). Every other account parameter takes DIDs (`format: did`): paged lists and feeds (`getActorLikes`, `getActorReposts`, `listActorFollowers`, `listActorFollowing`, `listEntityFollowing`), graph and reaction lookups (`actor` on `getFollow`, `getFollows`, `getEntityFollow`, `getEntityFollows` and `getActorReactions`), and batch and filter arrays (`actors`, `authors`, `contributors`, `involvedActors`, `evaluators`, `subjects`). A handle costs one serial resolver request from Lua, which paged and batch requests should not pay on every call; a client resolves a handle once with `getActor` and passes the DID.

Parse `actor` with `actor_identifier` in [`identityResolver.lua`](happyview-modules/lua/shared/identityResolver.lua) and resolve a handle with `actor_mini_doc` in [`actorHandle.lua`](happyview-modules/lua/shared/actorHandle.lua), or with `actor_did` in [`actorDid.lua`](happyview-modules/lua/shared/actorDid.lua) when only the DID is needed. The one `blue.microcosm.identity.resolveMiniDoc` lookup checks the handle both ways: the resolver must return a valid DID together with the same handle, or the query fails with `HandleResolutionFailed`, so every such endpoint accepts and rejects the same handles. DID input makes no resolver call, except that `getActor` looks up the handle it returns. A new endpoint about one account follows this rule, or its query Lexicon says why not. Test a DID, a matching handle, a handle its DID does not claim and a failed lookup.

## Query plans

For new queries and changes to filtering, joins, ordering or pagination, update the [query audit](happyview-modules/query-paths.md). Provide an index-backed path for selective lookups, added as a new migration in `packages/record-validator/migrations`. A bounded page should not require work proportional to the whole collection without a documented reason. Check `EXPLAIN (ANALYZE, BUFFERS)` on realistic data, including common and rare values, misses, later pages and optional totals. Check generic prepared plans too: a bound collection name can make a partial index ineligible. Write the handler's fixed collection names with `collection_literal()` from `happyview-modules/lua/shared/collectionLiteral.lua`, never as bind parameters, so a partial index on the collection stays usable. Interpolate only handler constants; keep request data bound. Read records through `parsed_records()` from `happyview-modules/lua/shared/parsedRecords.lua`, which parses each record's JSON once: keep the filters inside it, on the stored row, and read sort keys, ranks and later conditions from the parsed `record` (see [Parsing each record once](happyview-modules/query-paths.md#parsing-each-record-once)). Small-table sequential scans are fine; look at rows visited and buffers, not just the scan name.

## Change gates

Three local checks for query changes. Each runs the generated Lua handlers on PGlite (in-process PostgreSQL 17) with HappyView's tables and every record validator migration, so build the bundles first (`pnpm --filter @hypercerts-org/happyview-modules run build:lua`). They need Lua 5.4, not Docker. Use trusted Git refs only: the gates run the base's Lua locally.

- **Response parity:** `pnpm parity --base <ref>` (default `HEAD`; use the immediate base of a stacked PR). It seeds the HTTP suites' fixtures, including hidden records and malformed dates, and serves them through a local stand-in for HappyView's XRPC queries. It runs the HTTP suites against it, then walks up to three pages of every list without required parameters, in both directions and with totals. Each request runs on the base's handlers and the working tree's, and any difference in result or error fails with a diff (`+` working tree, `-` base). It also fails if no request reaches a manifest query. It takes about two minutes. The stand-in decodes parameters and converts `db.raw` rows as HappyView does, and the HTTP suites pass against it.
- **Query plans:** `happyview-modules/tests/unit/plans/`, part of `pnpm test:unit`. `createPlanDatabase()` in `tests/pglite/plans.js` seeds about 80,000 records in 24 collections. `assertPlan(db, source, params, { indexes, seqScan: false, parsesOnce: true })` checks the generic plan (`plan_cache_mode=force_generic_plan`) of a handler's query: the indexes it must use, no sequential scan of `happyview_records`, and at most one `record::jsonb` cast per row in any plan node. Pass `generic: false` for a custom plan and `call` for a later query of the handler. `indexes.test.js` covers the indexes from migrations 002 to 011, the relationship lists with `includeTotal` (an actor's likes and reposts on a first and later page and for a miss, and the lists that always count), the five searches with `includeTotal` (an indexed term in both sort modes, on a first and later page, and a miss), `searchActors` on both name indexes (a broad and a rare term in both sort modes, a later page, a miss and 100 actors, also under custom plans), every query of `getProfile` and `getOrganization` through `(did, collection)` for an indexed account and a miss, and the follower, reaction, evaluation, acknowledgement, attachment and measurement subject indexes, the collection items and tags indexes, the evaluation evaluators index and the activity contributor indexes under custom plans too. It checks the evaluation, acknowledgement, attachment and measurement subject indexes, the collection items and tags indexes, the evaluation evaluators index and the activity contributor indexes on a database of their own (`tests/pglite/context-subjects.sql`, `tests/pglite/context-subject-arrays.sql`, `tests/pglite/collection-items-tags.sql` and `tests/pglite/activity-contributors.sql`), so their rows do not shift the statistics behind the other plans. `literal-collections.test.js` adds a partial probe index per collection and checks that generic plans of the list and lookup queries use it. `parse-once.test.js` checks that every list's default query, and every search for a term too short for the trigram indexes, with and without a total in both sort modes, parses each record once.
- **SQL timings:** `pnpm bench:sql <ref> [--explain]`, below.

## Comparing with real data

The gates above run on fixtures. Before a release, compare the deployed code with the new code on a snapshot of a real database:

```sh
# 1. Copy the tables the API reads (records, references, validation results) into CSV files.
#    Use a read-only role. No sessions, tokens or logs are copied.
SNAPSHOT_DATABASE_URL='postgres://...' pnpm snapshot:export --out snapshots/production

# 2. Build the bundles, then compare a base ref (default origin/production) with the working tree.
pnpm --filter @hypercerts-org/happyview-modules run build:lua
pnpm snapshot:compare --snapshot snapshots/production --base origin/production --out snapshot-report
```

`snapshot:export` reads all tables in one read-only, repeatable-read transaction. `snapshot:compare` loads the snapshot into two PGlite databases, one with the base ref's record validator migrations and one with the working tree's, so new indexes are built on the real rows and measured against their absence. For every query endpoint both sides declare, it builds requests from the Lexicon and from values in the snapshot:
- the required parameters filled in;
- one parameter varied at a time, with popular and sampled DIDs, record URIs and referenced URIs, and 1, 25 and 100 values for arrays;
- every enum value and boolean;
- the maximum `limit`;
- search terms taken from real names (common, middling, rare and two letters);
- cursor walks of up to five pages in each direction.

Each request runs on the base's handlers and the working tree's. Any difference in result or error is reported, and each request's SQL is timed on both sides (median of `--samples`, default 3, alternating sides).

The report goes to `snapshot-report/`:
- `summary.md`: per endpoint, requests, differing responses, and median and maximum query time before and after;
- `differences.md`: up to five diffs per endpoint;
- `results.json`: every request.

The command exits with status 1 when a response differs. Check each difference against the changes the release intends. Times are PGlite times: compare the two sides with each other, not with production. `--only <nsid,...>` limits the run to some endpoints. `snapshots/` and `snapshot-report/` are ignored by Git; delete a snapshot when you are done with it.

## Local SQL benchmark

Run from the root with the dependencies and Lua above. No Docker or live credentials needed.

```sh
pnpm --filter @hypercerts-org/happyview-modules run build:lua
pnpm bench:sql                         # HEAD vs working tree
pnpm bench:sql origin/main --explain   # or use the immediate base of a stacked PR
```

`happyview-modules/tests/benchmark/sql.js` uses the golden harness to capture the primary SQL and binds from each generated Lua bundle. It runs each side on an in-memory PGlite database with that side's record validator migrations, so a new index is measured against its absence; when the migrations match, both sides share one database. It checks the rows, then alternates execution order for ten samples each. `--explain` adds both plans. Use trusted Git refs only: the harness runs their Lua locally.

`listEntityFollowing` uses 1,000 subjects with duplicates, malformed and hidden records, and missing targets. Type-filtered cases check expected follow URIs and totals independently against fixed fixtures. Their timing baseline is an unfiltered page, since the base predates `collectionTypes`.

The cases search 2,000 activities and 2,000 collections by title, missing text, inline description, a two-letter substring, a common word and literal wildcard characters. The database also gets the [search index](happyview-modules/query-paths.md#search-index) from the validator's migration 003, as production does. Look for `hc_record_search_trgm` in selective plans and the default scan for the two-letter term. `searchProfiles`, `searchOrganizations` and `searchBadgeDefinitions` search the names and descriptions `actors.sql` and `records.sql` give the profiles, organizations and badge definitions, with the same kinds of terms, a miss and a selective relevance page; look for the indexes from migration 006. All five searches also count a broad term and a two-letter term, in both sort modes, against the same page without a count on the base. `searchActors`, new in TECH-908, runs each case against `searchProfiles` plus `searchOrganizations` with the same parameters on the base, the two calls it replaces, and checks the number of accounts.

The list cases measure 12,000 profiles (10,000 of them personal profiles without an organization), 1,000 organizations, 2,000 activities and collections, and 500 records each for 15 other collections. Each list also has a `default` page (25 rows) and a `default + total` page with the same parameters on both sides. `relationships.sql` adds 2,000 account follows, entity follows, likes and reposts published by one account and 2,000 of each received by another, with repeated relationships, legacy project follows and HappyView's reference rows, for the follow, follower, like, repost and recent-follow lists and follower counts, with popular, single and missing subjects for the follower, like and repost lists, an actor's likes and reposts with a total on a first and later page, for a single reaction and for a miss, and `includeTotal=true` on the lists that always count. The last cases load the plan tests' 12,000 badge awards and receipts, then their 12,000 evaluations, acknowledgements, attachments and measurements for subject filters with a popular subject, a single record, 100 subjects and a miss, the same evaluations for `evaluators` with a popular evaluator, a publisher with 40 evaluations, a single one, 100 evaluators and a miss, and their 12,000 collections for `itemUris` and `tagUris` on `listCollections` and `searchCollections` with a popular item or tag, a single one, 100 values, two tags shared or not shared by any collection, and misses, and their 12,000 activities for `contributors` and `involvedActors` on `listActivities` and `searchActivities` with a popular contributor, single inline, AT-URI and linked contributors, 100 DIDs, a publisher with 40 activities and a miss. Each `total` or `filtered` case compares a page without a count on the base to the same page with `includeTotal=true` on the working tree. SQL rows include the lookahead row or a count-only row on empty pages.

The `uris` cases compare 1, 10, 50 and 100 sequential primary `get` queries on the base with one filtered list query, plus hidden and missing records. The benchmark checks the returned rows in list order, including badge definitions and responses joined by the award query. With `--explain`, it prints the first individual lookup plan and the batch plan. The fixture uses the badge indexes from migration 002.

To measure another handler, add a `compare` call with `{ name, params }` cases and seed the relevant records and indexes alongside `search.sql`. By default ordered rows must match. Supply `check(after, before)` for an intentional change and `baseParams` for a capability the base does not support. These medians include local SQL execution and row decoding, not HTTP, follow-up hydration or production load. Repeat a surprising result and inspect the plans before drawing conclusions.

## API reference snapshots

When a change affects registered query Lexicons or their schemas, refresh the committed explorer artifacts from the current API manifest:

```sh
pnpm docs:sync
```

This updates `docs/sources/index.json`, the committed Lexicon snapshots, and both OpenAPI snapshots. It uses the repository-pinned `@hypercerts-org/lexicon` dependency and makes no HappyView requests. See [docs/README.md](docs/README.md) for the source and snapshot policy.

The same changes, and changes to the `@hypercerts-org/lexicon` or `@atproto/lex` version in `packages/api/package.json`, require regenerating the `@hypercerts-org/api` TypeScript package:

```sh
pnpm client:generate
```

`pnpm check` fails while the committed output in `packages/api/src/` is stale. See [packages/api/README.md](packages/api/README.md).

## HTTP runtime tests

`pnpm test:http` runs the suites in `happyview-modules/tests/http` against the actor, activity, badge-definition, badge-query, EVM-link, acknowledgement, collection, context-measurement, context attachment and evaluation, contributor-information, funding, location, profile, organization, feature, work-scope-tag, rights, vocabulary-tag, graph, contribution, and feed-reaction query XRPC endpoints installed from this checkout. These tests exercise real HTTP behavior against PostgreSQL, not only Lua handlers with a fake database.

The local runner requires a local Docker Compose daemon, `psql`, and the pinned PostgreSQL and HappyView images already cached locally. Set `PSQL_PATH` to the absolute path of a trusted `psql` executable:

```sh
PSQL_PATH="$(command -v psql)" pnpm test:http
```

Locally, Compose uses `--pull never`; if a pinned image is missing, the test fails before service startup. CI explicitly pulls the two digest-pinned test images before running the same command.

The runner discovers `*.http.test.js` suites and `*.fixture.js` fixture modules, then creates a random Compose project with loopback-only dynamic ports, PostgreSQL data on tmpfs, and a task-owned default bridge network. Once HappyView is healthy it builds `packages/record-validator` and applies its migrations to the disposable database, as an operator does before installing (the API's queries read `hc_validation.invalid_records`). It installs this checkout's manifest (the installer's own schema check runs against that database), seeds shared and HTTP fixtures, inserts the `invalidRecords` a fixture exports, runs the suites, and tears down only that generated Compose project and its temporary credentials. Fixtures are seeded only into the task-owned disposable database; fixture SQL helpers require an explicit disposable loopback database opt-in.

The bridge network permits container egress. HappyView receives loopback placeholder upstream URLs and proxy variables pointing to `127.0.0.1:9`; these are application-level settings, not network-level egress isolation. The installer and HTTP suites target only the task-owned loopback service.

The HTTP gate fails if it discovers no suites, executes no `node:test` cases, or runs only skipped cases. Current coverage includes:

- Funding record retrieval, repeated filters, publisher-sidecar hydration, and pagination.
- Badge-definition retrieval with an icon and allowed-issuer list, publisher-sidecar hydration, author and badge-type filters, `createdAt`/URI pagination ties, and named error responses.
- Rights record retrieval and author-filtered listing, nullable publisher sidecars, repeated-author OR filtering, and stable `createdAt`/URI cursor pagination.
- EVM-link lookup and listing, actor/address filters, `createdAt`/URI pagination ties in both directions, nullable sidecar hydration, and named error responses.
- Feature-query coverage in `happyview-modules/tests/http/features.http.test.js` exercises exact retrieval and hydrated or absent author sidecars, author/type and organization-presence filters, bidirectional `createdAt`/URI pagination ties, and named request errors.
- Contributor-information retrieval by exact AT-URI and listing with repeated-author filters, cursor pagination, hydrated and missing author sidecars, and named runtime errors.
- Work-scope-tag exact-URI retrieval, repeated-author filtering with an empty-result case, hydrated and null publisher sidecars, middle-position `indexedAt` fallback, tied pagination in both directions, and named error responses.
- Context-measurement exact retrieval and publisher-sidecar hydration, repeated author/subject filters and negative results, timestamp/URI tie pagination in both directions, missing sidecars, and named runtime errors.
- Acknowledgement exact retrieval and full-record preservation, hydrated and absent publisher sidecars, repeated author/subject filters, ascending and descending pagination across timestamp ties, and named errors.
- Badge-query baseline-aware definition feeds and discriminating filters, exact-version award/response lookups, recipient status, opt-in award totals across filters and past-the-end pages, raw response history, bidirectional tied pagination, nullable sidecars, and named runtime errors.
- Actor lookups by DID, including ordered duplicates, unknown actors, profile and organization projections, raw URI-matched primary locations, and named request errors, plus agreement between the organization endpoints and `getActors` per DID, with every response checked against the shared actor view Lexicon.
- Profile and organization queries across all four endpoints for each record type, including batch null results, profile-sidecar hydration, filters, opt-in list totals across pages, `createdAt`/URI pagination ties, and named errors.
- Vocabulary-tag exact-URI retrieval, repeated-author filtering and no-match behavior, hydrated and nullable sidecars, bidirectional pagination ties, unsupported-search rejection, and named errors.
- Context attachment and evaluation retrieval with publisher/evaluator sidecar hydration, list filters, pagination across tied `createdAt` values, and named runtime errors. Batched comment counts cover per-record counting, CID-independent subject matching, excluded non-comment attachments, and agreement with `listAttachments`.
- Activity retrieval with contributor-sidecar hydration, author/organization/contributor/URI filters, tied timestamp pagination, and literal wildcard search.
- Activity and collection search across `title`, `shortDescription` and inline `description.value`, excluding Leaflet text.
- Collection retrieval with CBOR-derived CIDs, URI-matched location/tag projections, author, organization, item and tag filters, `createdAt`/URI pagination ties, and source-order item pagination resolving current targets by URI while preserving pinned CIDs.
- Graph actor/entity lookups and lists, tied-key pagination, nullable profile/organization sidecars, entity target resolution, entity-follower totals across pages and empty pages, the global recent-follows `before` filter, and exclusion of legacy project follows (a `via` collection owned by the followed DID) across follow lookups, lists, counts, and the recent feed while real `via` follows stay. The `getFollows` and `getEntityFollows` batch queries also cover repeated target order and duplicates, explicit target keys, nullable raw views, and invalid-entry rejection. The `getFollowerCounts` batch covers mixed DID and entity subjects, input order and duplicates, deduplicated publishers, zero counts, agreement with each list endpoint's `totalCount`, and invalid-subject rejection.
- Feed-reaction subject and actor queries, earliest duplicate selection, URI-only subject matching across CIDs, distinct-actor totals, tied cursor pagination, page-only sidecar hydration, raw `via`/signature preservation, and actor queries without hydration.
- Contribution exact-record retrieval, repeated publisher filters, tied ascending/descending cursor pagination, nullable publisher sidecars, and named errors.
- Invalid-record hiding (`invalid-records.http.test.js`): rows listed in `hc_validation.invalid_records` with the record's cid disappear from exact lookups (`RecordNotFound`), lists, `totalCount`, comment and follower counts, sidecars (null), organization-presence filters and contributor information, while a row with another cid hides nothing. `invalid-records.switch-off.http.test.js` runs last, after the runner sets the HappyView script variable `HYPERCERTS_HIDE_INVALID_RECORDS` to `false`, and expects the same records back. Suites named `*.switch-off.http.test.js` always run in that second phase. A fixture that seeds records shared with other suites' unfiltered lists must account for them there.
- Badge, badge-query, acknowledgement, contribution, and rights HTTP fixtures with CBOR-derived record CIDs; contribution DIDs are distinct from baseline fixture identities.
- Location retrieval with nullable sidecars, repeated author/URI/location-type filters, unsupported-search errors, tied pagination in both directions, malformed/absent `createdAt` handling, and named errors.
- HTTP fixtures for activity, collection, funding, badge-definition, badge-query, EVM-link, acknowledgement, feature, work-scope-tag, contribution, contributor-information, actor, context-measurement, context attachment and evaluation, graph, location, measurement, and vocabulary-tag records use CBOR-derived CIDs.

For the pinned HappyView release, ordinary Lua `error()` exceptions return HTTP 500 JSON with `error: "script_error"` and `errorType: "runtime"`; the error name appears in `message`. Negative HTTP tests assert this observed behavior. It is not a statement of the ideal public HTTP status contract, and does not guarantee 4xx mapping for `RecordNotFound` or `InvalidRequest`.

## Smoke and e2e checks against a live API

Two read-only runners check a deployed API. They send anonymous `GET` requests only and never write.

```sh
API_BASE_URL=https://test.api.hypercerts.dev pnpm smoke   # one call per installed query, about 10 seconds
API_BASE_URL=https://test.api.hypercerts.dev pnpm e2e     # pagination walks, batches, count invariants, about 1-2 minutes
```

`--base-url <url>` works instead of `API_BASE_URL`. Run them against Test; Staging and Production are checked by CI.

- **Smoke** (`pnpm smoke`) calls every installed query once and checks that the answer has the right shape. It runs after each deploy and every 30 minutes on Production.
- **E2E** (`pnpm e2e`) does slower checks: it pages through lists, sends big batches and compares counts between endpoints. It runs nightly at 03:17 UTC on Test, Staging and Production.
- To force a deploy, run the Deploy workflow by hand from the environment's branch. Pushes that only change docs, tests or tooling skip the deploy.
- A new query needs a case in `happyview-modules/tooling/smoke-cases.js`, or `pnpm test:unit` fails.
- The API URLs for smoke and e2e are written in `smoke.yml` and `e2e-nightly.yml`; change them there if a URL changes.
- A failed deploy or e2e run sends a short Telegram message with a link to the run. The smoke test (after each deploy, and every 30 minutes on Production) sends a message only when its status changes: one when it starts failing, naming the failing checks, and one when it recovers. While it keeps failing or keeps passing, it stays silent. The alerts need the repository secrets `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID`; without them they are skipped.

How the post-deploy checks fit together (`deploy.yml`, `smoke.yml`, `e2e-nightly.yml`):

```mermaid
flowchart LR
  push["Push"] --> ignore{"Docs/tests only?"}
  ignore -- yes --> skip["Skip"]
  ignore -- no --> guard["Branch guard"]
  manual["Manual deploy"] --> guard
  guard --> deploy["Deploy"]
  deploy --> smoke["Smoke test"]
  cron["Cron, every 30 min"] --> smoke
  nightly["Nightly"] --> e2e["E2E checks"]
  deploy -- failure --> tg["Telegram alert"]
  smoke -- "status change" --> tg
  e2e -- failure --> tg
```

- **Push:** to `main`, `staging` or `production`. If every changed file is in the workflow's `paths-ignore` (docs, tests, tooling), there is no deploy and no smoke test.
- **Branch guard:** the `resolve` job maps `main` to Test, `staging` to Staging and `production` to Production. A manual dispatch must pick the environment that matches its branch, and an optional rollback commit must be a full SHA.
- **Deploy:** one `deploy` job per environment, never cancelled midway; it runs `install:api --override`, then the smoke test in the same job so the deploy lock covers it.
- **Smoke test (`pnpm smoke`):** entered after a deploy, or from `smoke.yml` (Production every 30 minutes, or on demand for any environment).
  - Phase 1 calls the list endpoints and collects seed records; an entity-follow discovery step follows; phase 2 runs the lookups that need those seeds.
  - Every response is checked against its Lexicon output schema and the invariants (page size, `totalCount`, count order, `uri` echo).
  - Manifest coverage: every installed query must have a smoke case.
- **E2E checks (`pnpm e2e`):** `e2e-nightly.yml` at 03:17 UTC, Test, then Staging, then Production. Pagination walks (at most 60 pages), 100-subject batches, and loosely compared cross-endpoint counts.
- **Retries:** both runners' HTTP client retries a timeout or network error 3 times (1s, 2s, 4s); 4xx and 5xx responses fail at once.
- **Telegram alert:** sent if the `TELEGRAM_*` secrets are set.
  - A failed deploy (before the smoke test), a `smoke.yml` run that fails before its smoke test finishes, and a failed e2e run alert every time.
  - The smoke test alerts only when its result differs from the previous run whose smoke test finished: one failure message when it starts failing, one "recovered" message when it passes again, nothing in between. Cancelled and skipped runs are ignored.
  - `smoke.yml` compares with the previous run of the same environment (matched by its run name, `Smoke <environment>`), by the result of its smoke step. The post-deploy smoke test compares with the previous deploy to the same branch whose smoke test finished. The two do not see each other's results.
  - With no previous result to compare (first run, no comparable recent run, GitHub API read fails), a failure alerts and a pass stays silent.
  - The previous runs are read with the job's `GITHUB_TOKEN` (`actions: read`); nothing else is stored. The logic is in `.github/actions/telegram-alert/status-change.mjs`.
  - Sending an alert never changes the job result.
- Both runners write a results table to the GitHub step summary.

## Operations with external effects

For pull requests that change the installable API bundle or operator-visible behavior, add a release note following the [Changesets guidance](.changeset/README.md). Documentation-only or endpoint-explorer-only changes do not need a Changeset.

`pnpm install:api` first checks that `hc_validation.invalid_records` and the functions of migration 011 exist in HappyView's database when `HYPERCERTS_VALIDATION_DATABASE_URL` (a read-only `postgres://` URL) is set, and refuses to write anything when the record validator's migrations have not run; without the URL it only warns. It then sends admin requests to a HappyView instance and uploads declared assets. By default, conflicting declared assets stop the install before asset writes; `pnpm install:api --override` explicitly replaces only those conflicts. Override does not bypass source/dependency validation or authentication. If a write request errors, the installer checks the installed asset and treats it as complete only if it matches the bundle. Writes are not rolled back if a later asset fails. Run the installer only for an explicitly approved target with an approved token. Review the target and release notes before installing a released bundle; see [happyview-modules/README.md](happyview-modules/README.md) for release installation and the optional `HYPERCERTS_HANDLE_RESOLVER_URL` override (the installer never touches it).
