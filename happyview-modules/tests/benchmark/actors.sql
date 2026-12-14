-- Shares the database with search.sql. One hidden record per collection,
-- tied timestamps and 50 public organizations matching both requested types.
INSERT INTO happyview_records
SELECT 'at://' || did || '/' || nsid || '/self', did, nsid, 'self',
  (jsonb_build_object('$type', nsid, 'createdAt', stamp) ||
   CASE WHEN nsid = 'app.certified.actor.profile'
     THEN jsonb_build_object('displayName', 'Profile ' || i)
     ELSE jsonb_build_object(
       'visibility', CASE WHEN i % 2 = 0 THEN 'public' ELSE 'unlisted' END,
       'organizationType', CASE WHEN i % 20 IN (0, 1)
         THEN ARRAY['association', 'cooperative'] ELSE ARRAY['community'] END)
   END)::text, 'cid' || i, stamp, stamp
FROM (VALUES ('app.certified.actor.profile', 2000), ('app.certified.actor.organization', 1000)) AS kinds(nsid, n)
CROSS JOIN LATERAL generate_series(1, n) AS i
CROSS JOIN LATERAL (SELECT 'did:web:actor' || i || '.invalid', '2025-01-01T00:00:00Z') AS props(did, stamp);

INSERT INTO hc_validation.invalid_records (uri, cid, collection, errors, lexicon_rev)
SELECT uri, cid, collection, '[]', 'test' FROM happyview_records WHERE did = 'did:web:actor1000.invalid';
ANALYZE;
