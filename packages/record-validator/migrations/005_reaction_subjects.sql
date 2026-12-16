-- migrate:no-transaction
-- Indexes for the Hypercerts API's reaction lists by subject ("who liked or
-- reposted this record") on HappyView's table. Built concurrently, outside a
-- transaction, so HappyView keeps writing while they build. Every statement
-- must be safe to repeat: a failed run is retried by the next migrate. See
-- happyview-modules/query-paths.md.
-- Equality lookups only, so hash keys stay fixed-size even for oversized
-- subjects in records that fail Lexicon validation.

-- getLikes. Like counts keep using happyview_record_refs(target_uri,
-- collection); the list reads the subject field itself, so it does not depend
-- on refs being written.
CREATE INDEX CONCURRENTLY IF NOT EXISTS hc_like_subject_uri
    ON happyview_records USING hash ((record::jsonb->'subject'->>'uri'))
    WHERE collection = 'app.certified.feed.like';

-- getReposts, as for likes.
CREATE INDEX CONCURRENTLY IF NOT EXISTS hc_repost_subject_uri
    ON happyview_records USING hash ((record::jsonb->'subject'->>'uri'))
    WHERE collection = 'app.certified.feed.repost';

ANALYZE happyview_records;
