---
'@hypercerts-org/happyview-modules': minor
'@hypercerts-org/api': minor
---

You can now count search results. Pass `includeTotal=true` to `searchActivities`, `searchCollections`, `searchBadgeDefinitions`, `searchProfiles` or `searchOrganizations` for a `totalCount` of the visible records matching the search term and every filter, before cursor and limit and also on an empty page, with `sortBy=createdAt` or `sortBy=relevance`. Without the flag, or with `false`, responses are unchanged; previously the searches rejected the parameter. The five search Lexicons now describe `search`, `sortDirection`, `limit`, `cursor` and the output `cursor` with the same wording, and `searchProfiles` and `searchOrganizations` state why they filter accounts by `actors` instead of `authors` and `uris`. The search conventions are documented in `CONTRIBUTING.md` under "Search endpoints".
