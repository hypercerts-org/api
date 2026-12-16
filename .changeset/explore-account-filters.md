---
'@hypercerts-org/happyview-modules': minor
'@hypercerts-org/api': minor
---

Account lists can now leave out organizations and unlisted accounts before paging. `listProfiles` and `searchProfiles` accept `hasOrganizationRecord` (`false` keeps accounts without an organization record) and `excludeUnlisted`; `listOrganizations` and `searchOrganizations` accept `excludeUnlisted`. `excludeUnlisted=true` leaves out only organizations whose visibility is explicitly `unlisted`, and is rejected together with `visibility=unlisted`. Totals count with the same filters. Without the new parameters, responses are unchanged.
