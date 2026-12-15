-- migrate:no-transaction
-- Trigram indexes for the Hypercerts API's searchProfiles, searchOrganizations
-- and searchBadgeDefinitions, as 003 does for activities and collections. They
-- accelerate the escaped LIKE patterns on each collection's searched fields.
-- Built concurrently, outside a transaction, so HappyView keeps writing while
-- they build. Every statement must be safe to repeat: a failed run is retried
-- by the next migrate. Migration 003 enables pg_trgm. See
-- happyview-modules/query-paths.md.

-- searchProfiles, and the profile half of searchOrganizations.
CREATE INDEX CONCURRENTLY IF NOT EXISTS hc_profile_search_trgm
ON happyview_records USING gin (
  lower(record::jsonb->>'displayName') gin_trgm_ops,
  lower(record::jsonb->>'description') gin_trgm_ops
)
WHERE collection = 'app.certified.actor.profile';

-- searchOrganizations.
CREATE INDEX CONCURRENTLY IF NOT EXISTS hc_organization_search_trgm
ON happyview_records USING gin (lower(record::jsonb->>'legalName') gin_trgm_ops)
WHERE collection = 'app.certified.actor.organization';

-- searchBadgeDefinitions.
CREATE INDEX CONCURRENTLY IF NOT EXISTS hc_badge_definition_search_trgm
ON happyview_records USING gin (
  lower(record::jsonb->>'title') gin_trgm_ops,
  lower(record::jsonb->>'description') gin_trgm_ops
)
WHERE collection = 'app.certified.badge.definition';

ANALYZE happyview_records;
