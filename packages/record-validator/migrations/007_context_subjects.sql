-- migrate:no-transaction
-- Indexes for the Hypercerts API's evaluation and acknowledgement lists by
-- subject ("evaluations or acknowledgements of this record") on HappyView's
-- table. Built concurrently, outside a transaction, so HappyView keeps writing
-- while they build. Every statement must be safe to repeat: a failed run is
-- retried by the next migrate. See happyview-modules/query-paths.md.
-- Equality lookups only (including IN), so hash keys stay fixed-size even for
-- oversized subjects in records that fail Lexicon validation.

-- listEvaluations subjects. The list reads the subject field itself, so it does
-- not depend on happyview_record_refs being written.
CREATE INDEX CONCURRENTLY IF NOT EXISTS hc_evaluation_subject_uri
    ON happyview_records USING hash ((record::jsonb->'subject'->>'uri'))
    WHERE collection = 'org.hypercerts.context.evaluation'
      AND record::jsonb->'subject'->>'uri' IS NOT NULL;

-- listAcknowledgements subjects, as for evaluations.
CREATE INDEX CONCURRENTLY IF NOT EXISTS hc_acknowledgement_subject_uri
    ON happyview_records USING hash ((record::jsonb->'subject'->>'uri'))
    WHERE collection = 'org.hypercerts.context.acknowledgement'
      AND record::jsonb->'subject'->>'uri' IS NOT NULL;

ANALYZE happyview_records;
