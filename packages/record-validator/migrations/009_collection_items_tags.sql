-- migrate:no-transaction
-- Indexes for the Hypercerts API's collection lists and searches by item
-- ("collections containing these records") and by tag ("collections with all
-- of these tags") on HappyView's table. Built concurrently, outside a
-- transaction, so HappyView keeps writing while they build. Every statement
-- must be safe to repeat: a failed run is retried by the next migrate. See
-- happyview-modules/query-paths.md.
-- itemUris matches an item anywhere in the items array with containment:
-- items @> ANY of the arrays [{"itemIdentifier": {"uri": ...}}], one per
-- requested item, built once per query. tagUris is one containment listing
-- every requested tag: tags @> [{"uri": ...}, {"uri": ...}, ...].
-- jsonb_path_ops keeps the GIN index small and supports exactly @>.

-- listCollections and searchCollections itemUris. The lists read the items
-- array itself, so they do not depend on happyview_record_refs being written.
CREATE INDEX CONCURRENTLY IF NOT EXISTS hc_collection_items
    ON happyview_records USING gin ((record::jsonb->'items') jsonb_path_ops)
    WHERE collection = 'org.hypercerts.collection';

-- listCollections and searchCollections tagUris, as for items.
CREATE INDEX CONCURRENTLY IF NOT EXISTS hc_collection_tags
    ON happyview_records USING gin ((record::jsonb->'tags') jsonb_path_ops)
    WHERE collection = 'org.hypercerts.collection';

ANALYZE happyview_records;
