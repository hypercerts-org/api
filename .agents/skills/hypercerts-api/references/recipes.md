# Consumer workflow recipes

These recipes show endpoint choice and the data to carry between calls. For exact parameters, response fields, cursor rules, or declared errors, inspect the corresponding operation and schemas in the [bundled OpenAPI contract](openapi.json).

## Search or list activities

1. **Choose by the question.** Use `org.hypercerts.claim.searchActivities` for a text search. Its required `search` is currently a case-insensitive literal substring of title or short description. Use `org.hypercerts.claim.listActivities` when the task is structured discovery by author, contributor, involved actor, URI, or organization-record presence and does not need text matching.
2. **Use the correct actor role.** `authors` means the activity repository-owner DID; `contributors` filters contributor DIDs; `involvedActors` has its own combined meaning. Do not substitute one because the same DID appears in the record.
3. **Build a bounded page.** Send a moderate `limit` and the exact filters/sort documented for that operation. Array-valued filters use repeated unbracketed query keys where declared. Search/filter combination and array OR/AND semantics are operation-specific.
4. **Continue consistently.** If the response includes a cursor, carry it forward with the same search, all filters, and sort direction. Stop when the cursor is omitted. A changed filter or direction starts a new traversal; do not attach an old cursor to a new query.
5. **Use a detail call only when needed.** A returned activity includes its URI/CID and hydrated view. For a later exact lookup, pass its AT-URI to `org.hypercerts.claim.getActivity`.

**Likely failure modes:** `search` is required even if the client wants a text search; invalid filters/cursors are not “no results”; a required hydration/query failure can fail the operation rather than produce a partial activity list. A missing exact activity from `getActivity` is distinct from an empty list. Check the operation's declared error codes and see [reliability.md](reliability.md).

## Load exact collection item versions

1. If the collection URI is known, optionally load its current indexed view with `org.hypercerts.collection.getCollection` and retain the collection AT-URI. Do not treat that URI as a CID-pinned collection version.
2. Call `org.hypercerts.collection.listCollectionItems` with `collection=<full collection AT-URI>` and a bounded `limit`. It follows the collection's embedded item order; there is no `sortDirection` parameter.
3. Preserve each item's `itemIdentifier.uri` **and** `itemIdentifier.cid`. This strong reference identifies the intended item version. Consume the resolved `record` only as that exact version; do not replace a null result with a newer record found by URI alone.
4. `record` may be null when the exact version is unavailable or the kind is unsupported. Nested collections are returned as one-level summaries, not recursively expanded. A null resolution is a valid item result, not necessarily a failed page.
5. For another page, reuse the same collection URI and cursor. The cursor follows the latest indexed collection at that URI across pages, not a pinned collection version. If the collection changes, item additions/removals/reordering can cause repeats or skips; the endpoint does not promise snapshot pagination.

**Likely failure modes:** passing a record URI where the required collection URI belongs; discarding CID and accidentally displaying a different version; assuming nested collections are expanded; or assuming pages represent one immutable collection snapshot. Inspect `org.hypercerts.collection.listCollectionItems` and `org.hypercerts.collection.getCollection` in the [bundled OpenAPI contract](openapi.json) before relying on resolution details.

## Check one actor's reactions for known subjects

1. Call `app.certified.feed.getActorReactions` with `actor` as the repository-owner DID and `subjects` as 1–100 full record AT-URIs. Send each URI as a repeated unbracketed `subjects` query parameter; do not comma-join or bracket the key.
2. Keep the input order and duplicates when the caller needs one result per occurrence. The response's `results` array preserves both and repeats the requested AT-URI in each item's `subject` field.
3. Each result contains the actor's earliest indexed raw `like` and `repost` for that subject URI, or null for either reaction when none is indexed. Subject matching ignores CID. A non-null view preserves its reaction record `uri` and `cid`; retain them when the application needs to identify that record through a separate write-capable API.
4. A null is a successful indexed absence, not proof that no source record exists. Query failures are errors, not null reactions. Consider index freshness before showing a definitive “not reacted” state.

**Likely failure modes:** passing handles instead of a DID, sending a collection-less or malformed AT-URI, exceeding the 100-subject bound, deduplicating the response by URI when occurrences matter, or treating a failed indexed query as absence. Inspect the operation in the [bundled OpenAPI contract](openapi.json) and see [reliability.md](reliability.md).

## Load profile and organization context

For an actor view by DID, use `app.certified.actor.getActor` or batch 1–100 repeated `actors` DIDs with `app.certified.actor.getActors`. Each occurrence gets a view with nullable `profile`, `organization`, and `location`, even when nothing is indexed. A view does not verify that the account exists. Neither query accepts a handle as input. Only `getActor` makes one best-effort handle lookup; `handle` is omitted if resolution fails, and always omitted by `getActors` and other endpoints.

1. For one actor profile, call `app.certified.actor.getProfile` with a DID or handle. For many known actor DIDs, use `app.certified.actor.getProfiles` with repeated `actors` values; the returned results correspond to the input occurrences and `profile` can be null.
2. For organization sidecar context, use `app.certified.actor.getOrganization` with an actor DID or batch known DIDs with `app.certified.actor.getOrganizations`. In batch results, an absent organization is represented by a null `organization` for that actor. The organization actor view's `profile` may independently be null. Each organization actor view (`getOrganization`, `getOrganizations`, `listOrganizations`, `searchOrganizations`) also carries `location`: the resolved `app.certified.location` record the sidecar's `location` reference points to, unchanged (a blob payload stays a blob reference, with no URL), or null when the sidecar has no location reference, the reference is not a location record, or that record is not indexed. It is matched by AT-URI, so if its `cid` differs from `organization.record.location.cid` it is a different indexed version, which may be older or newer than the referenced one. The same location rules apply to `getActor` and `getActors`. Additional locations stay as strong references in the organization record, and images remain raw blobs or URI references.
3. Use `listProfiles` / `listOrganizations` to browse and the corresponding `search...` endpoint for text discovery. Do not try to resolve handles in the batch APIs: their contract is DID input. `getProfile` handle resolution depends on the deployment's resolver (Slingshot by default) and is not independent DID-document verification.
4. When another endpoint already returns an author/actor view, inspect that view's contract before issuing a second hydration call. Optional profile or organization projections can be null; fetching the full view again may add work without making the indexed data fresher.

**Likely failure modes:** treating no indexed profile as an invalid DID, interpreting a missing organization sidecar as a missing actor, assuming profile and organization presence move together, or treating handle resolution failure as proof that the actor has no profile. See [reliability.md](reliability.md) for the distinction between null, not-found, and query failure.

## Read badge award response status

1. For one known award, call `app.certified.badge.getBadgeAward` with the award's full AT-URI. The `badgeAward` view exposes `responseStatus`: `accepted`, `rejected`, or `unanswered`.
2. Treat `unanswered` as a successful award with no eligible response in the indexed view. Its `recipientResponse` is nullable. A missing badge definition projection (`badge: null`) is separate from response status.
3. When discovering multiple awards, use `app.certified.badge.listBadgeAwards` and its documented filters/page rules; status is part of those award views. Use `app.certified.badge.getBadgeResponse` for one known raw response URI or `app.certified.badge.listBadgeResponses` to inspect raw responses, optionally filtering by award AT-URI.
4. Do not infer an award's derived status solely from whichever raw response records happen to be in a partial page. `getBadgeAward` is the direct status surface; its exact latest-eligible-response rule is defined in the bundled OpenAPI operation.

**Likely failure modes:** confusing `RecordNotFound` for the award with `unanswered`; assuming a raw response list is a status summary; or treating a null definition projection as a rejected/unanswered response. Inspect `app.certified.badge.getBadgeAward` and `app.certified.badge.listBadgeResponses` in the [bundled OpenAPI contract](openapi.json) for their exact parameters, response fields, and declared errors.

## Read a person's memberships

A membership is an `app.certified.badge.award` in the organization's repository whose definition has `badgeType: "membership"` and whose `subject` is the member's DID. The member consents with an `app.certified.badge.response` in their own repository.

1. Call `app.certified.badge.listBadgeAwards` with `subjects=<member DID>`, `badgeTypes=membership`, `issuedByDefinitionAuthor=true`, `responseMatch=uri` and `definitionMatch=uri`. Add `responses=accepted` to show only memberships the member accepted. One request returns each award with its definition and the member's response.
2. Read each award: `did` and `author` are the issuing organization, with its indexed profile and organization sidecars; `badge` is the membership definition, whose `record.title` names the group; `record.note` is the role, as display text that grants nothing; `record.validFrom` and `record.validUntil` bound the membership. A `validUntil` in the past means the membership ended; it is still a true statement about the past, not a revocation.
3. `issuedByDefinitionAuthor=true` keeps only awards published by the account that published the definition, the DID in the award's `record.badge.uri`. Without it, any account can award another organization's membership badge. It does not check the definition's `allowedIssuers`; when that matters, check that `badge.record.allowedIssuers`, if present, lists the award's `did`.
4. `responseMatch=uri` matches the member's latest `accepted` or `rejected` response to the award's URI, whichever award version the response names. The default, `exact`, counts only a response naming the award's current CID, so an award edited after consent (to set `validUntil` or change the role) reads as `unanswered`. Either way, only a response written by the award's subject counts. `getBadgeAward` takes the same `responseMatch` for one known award.
5. `definitionMatch=uri` joins the definition's latest indexed version by URI, so a membership keeps its `badge` and still matches `badgeTypes=membership` after the organization edits the definition, for example to rename the group. `badge.cid` can then differ from `record.badge.cid`. The default, `exact`, joins only the version the award names: after such an edit the award has `badge: null` and drops out of `badgeTypes=membership`. `getBadgeAward` takes the same `definitionMatch`.
6. For a fuller organization card, pass the award DIDs to `app.certified.actor.getActors` (batch, no handle) or one DID to `app.certified.actor.getActor` (best-effort handle). Both include the primary location.

**Likely failure modes:** passing a handle in `subjects`; omitting `issuedByDefinitionAuthor` and showing a membership claimed by an unrelated account; using the default `exact` response match and showing an ended membership as unanswered; using the default `exact` definition match and losing every member of a renamed group; treating an ended membership as revoked; treating `note` as a permission. A server that predates `issuedByDefinitionAuthor`, `responseMatch` and `definitionMatch` rejects them with `InvalidRequest`.
