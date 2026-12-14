-- Optional. Requires pg_trgm. Run in autocommit mode; see happyview-modules/README.md.
CREATE INDEX CONCURRENTLY IF NOT EXISTS hc_record_search_trgm
ON happyview_records USING gin (
  lower(record::jsonb->>'title') gin_trgm_ops,
  lower(record::jsonb->>'shortDescription') gin_trgm_ops,
  lower(CASE WHEN record::jsonb->'description'->>'$type' = 'org.hypercerts.defs#descriptionString'
             THEN record::jsonb->'description'->>'value' END) gin_trgm_ops
)
WHERE collection IN ('org.hypercerts.claim.activity', 'org.hypercerts.collection');
