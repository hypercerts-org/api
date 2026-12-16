-- 1,000 subjects: 800 collections (640 projects before exclusions), 200 missing.
-- The program replaces one project, another project is hidden. Hide the last
-- follow independently, leaving 999 relationships and 638 resolved projects.
WITH targets AS (
  SELECT i, 'did:web:targets.invalid' AS did, 'org.hypercerts.collection' AS nsid,
    CASE WHEN i = 799 THEN 'program' WHEN i % 5 = 0 THEN 'list' ELSE 'project' END AS kind,
    '2025-01-01T00:00:00Z' AS stamp
  FROM generate_series(1, 800) i
)
INSERT INTO happyview_records
SELECT 'at://' || did || '/' || nsid || '/' || i, did, nsid, i,
  jsonb_build_object('type', kind)::text, 'target' || i, stamp, stamp
FROM targets;

WITH follows AS (
  SELECT 'did:web:follower.invalid' AS did, 'app.certified.graph.entityFollow' AS nsid,
    CASE WHEN i = 0 THEN 'bad' WHEN i > 1000 THEN 'z' || i ELSE 'r' || lpad(i::text, 4, '0') END AS key,
    CASE WHEN i = 0 THEN 'not-an-at-uri'
      ELSE 'at://did:web:targets.invalid/org.hypercerts.collection/' || ((i - 1) % 1000 + 1) END AS subject,
    '2025-01-01T00:00:00Z' AS stamp
  FROM generate_series(0, 1100) i
)
INSERT INTO happyview_records
SELECT 'at://' || did || '/' || nsid || '/' || key, did, nsid, key,
  jsonb_build_object('subject', jsonb_build_object('uri', subject), 'createdAt', stamp)::text,
  'follow' || key, stamp, stamp
FROM follows;

INSERT INTO hc_validation.invalid_records (uri, cid, collection, errors, lexicon_rev)
SELECT uri, cid, collection, '[]', 'test' FROM happyview_records WHERE cid IN ('target798', 'followr1000');
ANALYZE;

-- HappyView writes a reference row for every `at://` string in a record; these
-- are the subjects the follower and reaction counts read.
INSERT INTO happyview_record_refs (source_uri, target_uri, collection)
SELECT uri, record::jsonb->'subject'->>'uri', collection FROM happyview_records
WHERE collection = 'app.certified.graph.entityFollow' AND record::jsonb->'subject'->>'uri' LIKE 'at://%';
ANALYZE;
