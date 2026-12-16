-- migrate:no-transaction
-- Indexes for the Hypercerts API's attachment and measurement lists by subject
-- ("attachments or measurements of these records") on HappyView's table.
-- Built concurrently, outside a transaction, so HappyView keeps writing while
-- they build. Every statement must be safe to repeat: a failed run is retried
-- by the next migrate. See happyview-modules/query-paths.md.
-- The lists match a subject anywhere in the subjects array with containment:
-- subjects @> ANY of the arrays [{"uri": ...}], one per requested subject,
-- built once per query. See query-paths.md for why it is not written as
-- containments joined with OR.
-- jsonb_path_ops keeps the GIN index small and supports exactly @>.

-- listAttachments subjects. The list reads the subjects array itself, so it
-- does not depend on happyview_record_refs being written.
CREATE INDEX CONCURRENTLY IF NOT EXISTS hc_attachment_subjects
    ON happyview_records USING gin ((record::jsonb->'subjects') jsonb_path_ops)
    WHERE collection = 'org.hypercerts.context.attachment';

-- listMeasurements subjects, as for attachments.
CREATE INDEX CONCURRENTLY IF NOT EXISTS hc_measurement_subjects
    ON happyview_records USING gin ((record::jsonb->'subjects') jsonb_path_ops)
    WHERE collection = 'org.hypercerts.context.measurement';

ANALYZE happyview_records;
