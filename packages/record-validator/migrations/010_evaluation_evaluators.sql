-- migrate:no-transaction
-- Index for the Hypercerts API's evaluation list by evaluator ("evaluations
-- these accounts made") on HappyView's table. Built concurrently, outside a
-- transaction, so HappyView keeps writing while it builds. Every statement
-- must be safe to repeat: a failed run is retried by the next migrate. See
-- happyview-modules/query-paths.md.
-- evaluators matches a bare DID anywhere in the evaluators array with
-- containment: evaluators @> ANY of the arrays [{"did": ...}], one per
-- requested evaluator, built once per query. Evaluators are DIDs, not AT-URIs,
-- so happyview_record_refs cannot serve this filter.
-- jsonb_path_ops keeps the GIN index small and supports exactly @>.

-- listEvaluations evaluators.
CREATE INDEX CONCURRENTLY IF NOT EXISTS hc_evaluation_evaluators
    ON happyview_records USING gin ((record::jsonb->'evaluators') jsonb_path_ops)
    WHERE collection = 'org.hypercerts.context.evaluation';

ANALYZE happyview_records;
