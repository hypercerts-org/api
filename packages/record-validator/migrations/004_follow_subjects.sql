-- migrate:no-transaction
-- Indexes for the Hypercerts API's reverse follow lookups ("who follows this
-- account or project") on HappyView's table. Built concurrently, outside a
-- transaction, so HappyView keeps writing while they build. Every statement
-- must be safe to repeat: a failed run is retried by the next migrate. See
-- happyview-modules/query-paths.md.
-- Equality lookups only, so hash keys stay fixed-size even for oversized
-- subjects in records that fail Lexicon validation.

-- listActorFollowers and the DID counts of getFollowerCounts. An account
-- follow stores its subject as a bare DID, which is not an `at://` string,
-- so happyview_record_refs has no row for it.
CREATE INDEX CONCURRENTLY IF NOT EXISTS hc_follow_subject
    ON happyview_records USING hash ((record::jsonb->>'subject'))
    WHERE collection = 'app.certified.graph.follow';

-- listEntityFollowers. Entity follower counts keep using
-- happyview_record_refs(target_uri, collection); the list reads the subject
-- field itself, so it does not depend on refs being written.
CREATE INDEX CONCURRENTLY IF NOT EXISTS hc_entity_follow_subject_uri
    ON happyview_records USING hash ((record::jsonb->'subject'->>'uri'))
    WHERE collection = 'app.certified.graph.entityFollow';

ANALYZE happyview_records;
