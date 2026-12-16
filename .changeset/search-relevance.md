---
'@hypercerts-org/happyview-modules': minor
'@hypercerts-org/api': minor
---

The five search endpoints (`searchProfiles`, `searchOrganizations`, `searchActivities`, `searchCollections` and `searchBadgeDefinitions`) accept `sortBy=relevance`. Results are ranked across all pages: a name equal to the search term first, then names starting with it, names with a word starting with it, names containing it, and finally matches in other fields such as the description. Ties keep newest-first order (or oldest-first with `sortDirection=asc`). Organizations rank by the better of their legal name and profile display name. Relevance cursors are bound to `sortBy`. The default, `sortBy=createdAt`, returns the same results as before.
