-- Applied by every `migrate` run, not once: it is idempotent, so a deploy
-- re-installs the triggers if a HappyView table rebuild dropped them. The
-- migrate command sets lock_timeout so a busy happyview_records fails the
-- deploy fast instead of queueing behind long transactions and blocking writes.
DO $$
BEGIN
    IF to_regclass('happyview_records') IS NULL THEN
        RAISE EXCEPTION 'happyview_records does not exist in this database (search_path: %). Run HappyView against this database first so it creates its tables, then run this migration again.', current_setting('search_path');
    END IF;
END
$$;

-- The payload carries identifiers only, never the record body (NOTIFY payloads
-- are limited to 8000 bytes and records can be larger).
CREATE OR REPLACE FUNCTION hc_validation.notify_record() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    PERFORM pg_notify(
        'hc_validation_record',
        json_build_object(
            'v', 1,
            'uri', NEW.uri,
            'cid', NEW.cid,
            'collection', NEW.collection,
            'op', lower(TG_OP)
        )::text
    );
    RETURN NULL;
END
$$;

CREATE OR REPLACE TRIGGER hc_validation_notify_insert
    AFTER INSERT ON happyview_records
    FOR EACH ROW
    WHEN (NEW.collection LIKE 'org.hypercerts.%' OR NEW.collection LIKE 'app.certified.%')
    EXECUTE FUNCTION hc_validation.notify_record();

-- Not every HappyView write path bumps indexed_at or changes cid (local saves only
-- change `record`), so new content means a changed cid OR a changed record.
CREATE OR REPLACE TRIGGER hc_validation_notify_update
    AFTER UPDATE ON happyview_records
    FOR EACH ROW
    WHEN (
        (NEW.collection LIKE 'org.hypercerts.%' OR NEW.collection LIKE 'app.certified.%')
        AND (OLD.cid IS DISTINCT FROM NEW.cid OR OLD.record IS DISTINCT FROM NEW.record)
    )
    EXECUTE FUNCTION hc_validation.notify_record();
