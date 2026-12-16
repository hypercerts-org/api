---
"@hypercerts-org/happyview-modules": minor
"@hypercerts-org/api": minor
---

`app.certified.actor.getActor` now accepts a handle or DID in `actor`. Clients can load a profile, organization and primary location by handle without a preliminary `getProfile` request. The configured resolver must support `blue.microcosm.identity.resolveMiniDoc` by handle. An unresolved handle raises `HandleResolutionFailed`; an invalid resolver origin raises `HandleResolverConfigError`. DID lookups still return a view if handle resolution fails. `getActors` remains DID-only.
