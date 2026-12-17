-- migrate:no-transaction
-- Trigram index for the Hypercerts API's searchActivities and searchCollections.
-- It accelerates their escaped LIKE patterns on titles, short descriptions and
-- inline long descriptions. Built concurrently, outside a transaction, so
-- HappyView keeps writing while it builds. Every statement must be safe to
-- repeat: a failed run is retried by the next migrate.
-- pg_trgm is a trusted extension: a role with CREATE on the database can enable it.
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE INDEX CONCURRENTLY IF NOT EXISTS hc_record_search_trgm
ON happyview_records USING gin (
  lower(record::jsonb->>'title') gin_trgm_ops,
  lower(record::jsonb->>'shortDescription') gin_trgm_ops,
  lower(CASE WHEN record::jsonb->'description'->>'$type' = 'org.hypercerts.defs#descriptionString'
             THEN record::jsonb->'description'->>'value' END) gin_trgm_ops
)
WHERE collection IN ('org.hypercerts.claim.activity', 'org.hypercerts.collection');

ANALYZE happyview_records;
