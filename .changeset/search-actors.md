---
'@hypercerts-org/happyview-modules': minor
'@hypercerts-org/api': minor
---

Add `app.certified.actor.searchActors`, which finds people and organizations by name in one call: a profile's `displayName` or an organization's `legalName` (not descriptions, handles or DIDs). It returns one `actorView` per account, even when both names match, including organizations without a profile. Views are built as `getActors` builds them, so `handle` is omitted. The endpoint follows the search conventions: a required, trimmed, literal and case-insensitive `search`, `sortBy=createdAt` (the earlier of the account's profile and organization records) or `relevance` (the better of the two names), `sortDirection`, `limit`, `cursor`, and an opt-in `includeTotal` that counts accounts. Filter by `actors`, `hasOrganizationRecord` and `excludeUnlisted`. Known gaps, stated in the Lexicon: no accent folding, no Turkish dotless i, and a `+` in the query string is a literal plus. `@hypercerts-org/api` adds the generated query definitions and types.
