-- The timestamp the Hypercerts API's chronological lists sort records by, as
-- one function, so that an index (migration 013) can serve the order and the
-- (timestamp, URI) cursor instead of every page sorting the whole collection.
-- See happyview-modules/query-paths.md ("Chronological pages").
--
-- A record sorts by its own createdAt when that is a valid timestamp with an
-- explicit zone (Z or a numeric offset; -00:00, "unknown offset", is refused),
-- and otherwise by the row's indexed_at, then its created_at.
--
-- It takes the stored record text, not its createdAt, and never raises: a
-- record that is not valid jsonb (HappyView stores records as text, and JSON
-- with a \u0000 escape is valid JSON but not jsonb) sorts by its fallback
-- instead of failing the write that maintains the index.
--
-- IMMUTABLE is safe because the result never depends on the session:
-- - createdAt only counts in the ISO 8601 form the pattern pins, with a zone,
--   which PostgreSQL reads the same under every TimeZone and DateStyle;
-- - indexed_at and created_at are written by HappyView as RFC 3339 with a
--   zone. A date or date-time without a zone is read as UTC, the production
--   time zone, so the result matches today's; anything else (including words
--   like 'now') is skipped instead of being cast. Production had no value
--   without a zone on 2026-12-16.
--
-- PL/pgSQL, not SQL: an SQL function would be inlined, and the inlined
-- expression would parse the record's JSON once for every use of createdAt.
-- The body uses only built-in functions, because index maintenance runs with a
-- restricted search_path. No EXCEPTION block: that needs a subtransaction,
-- which a parallel query (or parallel index build) cannot start.
--
-- Do not change this function in place. hc_record_sort stores its results, so
-- a changed rule would leave the index disagreeing with the queries until a
-- REINDEX. Add a function with a new name and a new index instead.
CREATE OR REPLACE FUNCTION hc_record_sort_at(record text, indexed_at text, row_created_at text)
    RETURNS timestamptz
    LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE
    AS $$
DECLARE
  zoned constant text := '^[0-9]{4}-[0-9]{2}-[0-9]{2}T([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9]([.][0-9]+)?(Z|[+-]([01][0-9]|2[0-3]):[0-5][0-9])$';
  stored_zoned constant text := '^[0-9]{4}-[0-9]{2}-[0-9]{2}[T ][0-9]{2}:[0-9]{2}(:[0-9]{2}([.][0-9]+)?)?([Zz]|[+-][0-9]{2}(:?[0-9]{2})?)$';
  stored_plain constant text := '^[0-9]{4}-[0-9]{2}-[0-9]{2}([T ][0-9]{2}:[0-9]{2}(:[0-9]{2}([.][0-9]+)?)?)?$';
  fallback text;
  created text;
BEGIN
  IF pg_input_is_valid(record, 'jsonb') THEN
    created := record::jsonb->>'createdAt';
  END IF;
  IF created ~ zoned AND created !~ '-00:00$' AND pg_input_is_valid(created, 'timestamptz') THEN
    RETURN created::timestamptz;
  END IF;
  FOREACH fallback IN ARRAY ARRAY[indexed_at, row_created_at] LOOP
    IF fallback ~ stored_zoned AND pg_input_is_valid(fallback, 'timestamptz') THEN
      RETURN fallback::timestamptz;
    END IF;
    IF fallback ~ stored_plain AND pg_input_is_valid(fallback, 'timestamp') THEN
      RETURN fallback::timestamp AT TIME ZONE 'UTC';
    END IF;
  END LOOP;
  RETURN NULL;
END
$$;
