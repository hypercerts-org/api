---
"@hypercerts-org/happyview-modules": minor
"@hypercerts-org/api": minor
---

`app.certified.actor.getOrganization` now accepts a handle or DID in `actor`, like `getActor` and `getProfile`. All three resolve a handle with one `blue.microcosm.identity.resolveMiniDoc` lookup that checks it both ways, so they accept and reject the same handles. `getProfile` no longer calls `com.atproto.identity.resolveHandle` and now rejects a handle whose DID does not claim it back with `HandleResolutionFailed`: before, a domain pointed at another account's DID returned that account's profile. DID input to `getProfile` and `getOrganization` makes no resolver call. `getOrganization`'s `InvalidRequest` message now reads "actor must be a valid DID or handle", and it declares `HandleResolverConfigError` and `HandleResolutionFailed`. Every other account parameter stays DID-only (see CONTRIBUTING.md, Account identifiers).
