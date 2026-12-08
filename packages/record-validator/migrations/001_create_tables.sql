-- Failures only: a record that validates leaves no row here.
-- No foreign key to happyview_records: HappyView deletes rows from many code
-- paths and must never be blocked by, or cascade into, this schema.
CREATE TABLE hc_validation.invalid_records (
    uri          text PRIMARY KEY,
    cid          text NOT NULL,
    collection   text NOT NULL,
    errors       jsonb NOT NULL,
    lexicon_rev  text NOT NULL,
    checked_at   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX invalid_records_collection_idx ON hc_validation.invalid_records (collection);

-- Backup poll position, one row per collection. indexed_at is HappyView's raw
-- text value (see README); a row whose lexicon_rev differs from the running
-- worker's is dropped at startup, which re-checks that collection from zero.
CREATE TABLE hc_validation.cursor (
    collection   text PRIMARY KEY,
    indexed_at   text NOT NULL,
    uri          text NOT NULL,
    lexicon_rev  text NOT NULL,
    updated_at   timestamptz NOT NULL DEFAULT now()
);
