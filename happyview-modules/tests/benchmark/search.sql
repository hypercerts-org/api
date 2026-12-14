-- Relevant subset of HappyView's PostgreSQL schema. In particular, record is
-- text, so the cost of each record::jsonb expression is part of the benchmark.
CREATE TABLE happyview_records (
  uri text PRIMARY KEY, did text, collection text, rkey text,
  record text, cid text, indexed_at text, created_at text
);
CREATE INDEX ON happyview_records (collection);
CREATE INDEX ON happyview_records (did, collection);
CREATE INDEX ON happyview_records (collection, indexed_at DESC);
CREATE INDEX ON happyview_records (created_at DESC, uri DESC);
CREATE SCHEMA hc_validation;
CREATE TABLE hc_validation.invalid_records (uri text PRIMARY KEY, cid text, collection text);

-- Per collection: 10 title hits, 10 inline hits, 10 Leaflet decoys.
-- All fit on one page. Half have inline text, a quarter Leaflet, a quarter neither.
INSERT INTO happyview_records
SELECT 'at://did:web:bench.invalid/' || nsid || '/' || i, 'did:web:bench.invalid', nsid, i,
  jsonb_strip_nulls(jsonb_build_object(
    type_key, nsid, 'createdAt', stamp,
    'title', CASE WHEN i % 200 = 2 THEN 'Wetland survey' ELSE 'Forest survey' END || i,
    'shortDescription', CASE i
      WHEN 3 THEN 'Rate %_!\'
      WHEN 4 THEN 'Rate ab!\'
      ELSE 'Community monitoring' END,
    'description', CASE
      WHEN i % 2 = 0 THEN jsonb_build_object(type_key, 'org.hypercerts.defs#descriptionString',
        'value', repeat('Monitoring forest restoration. ', 16) ||
          CASE WHEN i % 200 = 0 THEN 'Kenya' ELSE 'Uganda' END)
      WHEN i % 4 = 1 THEN jsonb_build_object(type_key, 'pub.leaflet.pages.linearDocument',
        'blocks', jsonb_build_array(jsonb_build_object('block', jsonb_build_object(
          type_key, 'pub.leaflet.blocks.text', 'plaintext', CASE WHEN i % 200 = 1 THEN 'Kenya' ELSE 'Uganda' END))))
    END
  ))::text, 'cid' || i, stamp, stamp
FROM generate_series(1, 2000) AS i
CROSS JOIN (VALUES ('org.hypercerts.claim.activity'), ('org.hypercerts.collection')) AS kinds(nsid)
CROSS JOIN (VALUES ('2025-01-01T00:00:00Z', '$type')) AS constants(stamp, type_key);
ANALYZE;
