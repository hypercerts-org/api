-- migrate:no-transaction
-- The chronological lists of the Hypercerts API order by (sort timestamp, URI)
-- within one collection, and continue after a cursor with a row comparison on
-- the same pair. This index serves both, in either direction, so a page reads
-- about limit + 1 entries instead of sorting the collection. Built
-- concurrently, outside a transaction, so HappyView keeps writing while it
-- builds; safe to repeat. See 012_record_sort_timestamp.sql and
-- happyview-modules/query-paths.md ("Chronological pages").
CREATE INDEX CONCURRENTLY IF NOT EXISTS hc_record_sort
    ON happyview_records (collection, hc_record_sort_at(record::jsonb->>'createdAt', indexed_at, created_at) DESC, uri DESC);

ANALYZE happyview_records;
