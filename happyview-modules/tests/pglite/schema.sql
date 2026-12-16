-- The part of HappyView's PostgreSQL schema the API reads, with HappyView's
-- own indexes. Records are text, so every record::jsonb cast is part of a plan.
CREATE TABLE happyview_records (
  uri text PRIMARY KEY, did text NOT NULL, collection text NOT NULL, rkey text NOT NULL,
  record text NOT NULL, cid text NOT NULL, indexed_at text, created_at text NOT NULL
);
CREATE INDEX ON happyview_records (did, collection);
CREATE INDEX ON happyview_records (collection);
CREATE INDEX ON happyview_records (created_at DESC, uri DESC);
CREATE INDEX ON happyview_records (collection, indexed_at DESC);
CREATE TABLE happyview_record_refs (
  source_uri text NOT NULL, target_uri text NOT NULL, collection text NOT NULL,
  PRIMARY KEY (source_uri, target_uri)
);
CREATE INDEX ON happyview_record_refs (target_uri, collection);
-- The record validator's migrate creates its schema before the first migration.
CREATE SCHEMA hc_validation;
