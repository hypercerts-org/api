-- Account follows, entity follows, likes and reposts. did:web:fan.invalid
-- publishes 2,000 of each, one subject per record; 2,000 other accounts each
-- follow did:web:star.invalid and follow, like and repost its activity. Every
-- tenth record repeats an earlier relationship, and every 50th account follow
-- is a legacy project follow.
INSERT INTO happyview_records
SELECT 'at://' || did || '/' || nsid || '/' || rkey, did, nsid, rkey,
  jsonb_build_object('$type', nsid, 'createdAt', stamp, 'subject', subject,
    'via', CASE WHEN nsid = 'app.certified.graph.follow' AND i % 50 = 0
      THEN jsonb_build_object('uri', 'at://' || (subject #>> '{}') || '/org.hypercerts.collection/1') END)::text,
  'cid' || i, stamp, stamp
FROM generate_series(1, 2000) AS i
CROSS JOIN (VALUES ('app.certified.graph.follow'), ('app.certified.graph.entityFollow'),
  ('app.certified.feed.like'), ('app.certified.feed.repost'))
  AS kinds(nsid)
CROSS JOIN (VALUES ('fan'), ('star')) AS sides(side)
CROSS JOIN LATERAL (SELECT i % 10 = 0 AS repeated, 'r' || lpad(i::text, 4, '0') AS rkey,
  '2025-01-01T00:00:' || lpad((i % 60)::text, 2, '0') || 'Z' AS stamp) AS shape
CROSS JOIN LATERAL (SELECT
  CASE WHEN side = 'fan' THEN 'did:web:fan.invalid'
    ELSE 'did:web:account' || CASE WHEN repeated THEN i - 1 ELSE i END || '.invalid' END AS did,
  CASE WHEN nsid = 'app.certified.graph.follow' THEN
    to_jsonb(CASE WHEN side = 'star' THEN 'did:web:star.invalid'
      ELSE 'did:web:account' || CASE WHEN repeated THEN i - 1 ELSE i END || '.invalid' END)
  ELSE jsonb_build_object('uri', CASE WHEN side = 'star'
      THEN 'at://did:web:star.invalid/org.hypercerts.claim.activity/1'
      ELSE 'at://did:web:account' || CASE WHEN repeated THEN i - 1 ELSE i END ||
        '.invalid/org.hypercerts.claim.activity/1' END, 'cid', 'subject') END AS subject) AS parties;

-- HappyView writes a reference row for every `at://` string in a record; these
-- are the subjects the follower and reaction counts read.
INSERT INTO happyview_record_refs (source_uri, target_uri, collection)
SELECT uri, record::jsonb->'subject'->>'uri', collection FROM happyview_records
WHERE collection IN ('app.certified.graph.entityFollow', 'app.certified.feed.like', 'app.certified.feed.repost')
  AND record::jsonb->'subject'->>'uri' LIKE 'at://%'
ON CONFLICT DO NOTHING;
ANALYZE;
