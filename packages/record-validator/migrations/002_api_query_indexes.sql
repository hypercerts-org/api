-- migrate:no-transaction
-- Indexes for the Hypercerts API's badge and receipt queries on HappyView's
-- table. Built concurrently, outside a transaction, so HappyView keeps writing
-- while they build. Every statement must be safe to repeat: a failed run is
-- retried by the next migrate. See happyview-modules/query-paths.md.
-- These lookups use equality (including IN), not range scans. Hash keys stay
-- fixed-size even for oversized fields in records that fail Lexicon validation.
-- PostgreSQL rechecks equality on the heap; collisions cannot change results.

-- listBadgeAwards: both arms of the DID OR need an index. Do not equate
-- a record URI's authority with a DID subject.
CREATE INDEX CONCURRENTLY IF NOT EXISTS hc_award_subject_string
    ON happyview_records USING hash ((record::jsonb->>'subject'))
    WHERE collection = 'app.certified.badge.award'
      AND jsonb_typeof(record::jsonb->'subject') = 'string';

CREATE INDEX CONCURRENTLY IF NOT EXISTS hc_award_subject_did
    ON happyview_records USING hash ((record::jsonb->'subject'->>'did'))
    WHERE collection = 'app.certified.badge.award'
      AND record::jsonb->'subject'->>'$type' = 'app.certified.defs#did';

CREATE INDEX CONCURRENTLY IF NOT EXISTS hc_award_subject_uri
    ON happyview_records USING hash ((record::jsonb->'subject'->>'uri'))
    WHERE collection = 'app.certified.badge.award'
      AND record::jsonb->'subject'->>'uri' IS NOT NULL;

CREATE INDEX CONCURRENTLY IF NOT EXISTS hc_award_badge_uri
    ON happyview_records USING hash ((record::jsonb->'badge'->>'uri'))
    WHERE collection = 'app.certified.badge.award';

-- Common to listBadgeResponses and both award queries. Narrow to the
-- history of one award before checking CID, recipient and latest response.
CREATE INDEX CONCURRENTLY IF NOT EXISTS hc_response_award_uri
    ON happyview_records USING hash ((record::jsonb->'badgeAward'->>'uri'))
    WHERE collection = 'app.certified.badge.response';

-- listReceipts: party filters discriminate between DIDs and strong refs.
CREATE INDEX CONCURRENTLY IF NOT EXISTS hc_receipt_from_did
    ON happyview_records USING hash ((record::jsonb->'from'->>'did'))
    WHERE collection = 'org.hypercerts.funding.receipt'
      AND record::jsonb->'from'->>'$type' = 'app.certified.defs#did';

CREATE INDEX CONCURRENTLY IF NOT EXISTS hc_receipt_from_uri
    ON happyview_records USING hash ((record::jsonb->'from'->>'uri'))
    WHERE collection = 'org.hypercerts.funding.receipt'
      AND record::jsonb->'from'->>'$type' = 'com.atproto.repo.strongRef';

CREATE INDEX CONCURRENTLY IF NOT EXISTS hc_receipt_to_did
    ON happyview_records USING hash ((record::jsonb->'to'->>'did'))
    WHERE collection = 'org.hypercerts.funding.receipt'
      AND record::jsonb->'to'->>'$type' = 'app.certified.defs#did';

CREATE INDEX CONCURRENTLY IF NOT EXISTS hc_receipt_to_uri
    ON happyview_records USING hash ((record::jsonb->'to'->>'uri'))
    WHERE collection = 'org.hypercerts.funding.receipt'
      AND record::jsonb->'to'->>'$type' = 'com.atproto.repo.strongRef';

CREATE INDEX CONCURRENTLY IF NOT EXISTS hc_receipt_for_uri
    ON happyview_records USING hash ((record::jsonb->'for'->>'uri'))
    WHERE collection = 'org.hypercerts.funding.receipt'
      AND record::jsonb->'for'->>'uri' IS NOT NULL;

CREATE INDEX CONCURRENTLY IF NOT EXISTS hc_receipt_transaction
    ON happyview_records USING hash ((record::jsonb->>'transactionId'))
    WHERE collection = 'org.hypercerts.funding.receipt'
      AND record::jsonb->>'transactionId' IS NOT NULL;

ANALYZE happyview_records;
