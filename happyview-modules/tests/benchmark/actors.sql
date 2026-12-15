-- Shares the database with search.sql. One hidden record per collection,
-- tied timestamps and 50 public organizations matching both requested types.
-- Search text: 10 profiles and 10 organizations named "Wetland ...", a
-- "Kenya" description on every 200th profile, the rest "Uganda" or none, and
-- literal wildcard characters on account 3.
INSERT INTO happyview_records
SELECT 'at://' || did || '/' || nsid || '/self', did, nsid, 'self',
  (jsonb_build_object('$type', nsid, 'createdAt', stamp) ||
   CASE WHEN nsid = 'app.certified.actor.profile'
     THEN jsonb_strip_nulls(jsonb_build_object(
       'displayName', CASE WHEN i % 200 = 7 THEN 'Wetland Guardians ' ELSE 'Profile ' END || i,
       'description', CASE
         WHEN i = 3 THEN 'Rate %_!\'
         WHEN i % 2 = 0 THEN 'Community restoration in ' || CASE WHEN i % 200 = 0 THEN 'Kenya' ELSE 'Uganda' END
       END))
     ELSE jsonb_build_object(
       'legalName', CASE WHEN i = 3 THEN 'Rate %_!\' WHEN i % 100 = 9 THEN 'Wetland Cooperative ' || i
         ELSE 'Organization ' || i END,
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
