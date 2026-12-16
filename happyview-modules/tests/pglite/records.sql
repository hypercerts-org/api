-- 500 records per collection. Every tenth record matches the selective
-- filters; the final match is hidden. Repeated subjects must count once.
-- Badge definitions: 5 titled "Wetland steward", a "Kenya" description on
-- every 100th, and literal wildcard characters on definition 3.
WITH kinds(nsid) AS (VALUES
  ('app.certified.badge.definition'), ('app.certified.badge.response'), ('app.certified.badge.award'),
  ('app.certified.location'), ('app.certified.link.evm'),
  ('org.hypercerts.context.attachment'), ('org.hypercerts.context.acknowledgement'),
  ('org.hypercerts.context.measurement'), ('org.hypercerts.context.evaluation'),
  ('org.hypercerts.entity.feature'), ('org.hypercerts.claim.contribution'),
  ('org.hypercerts.claim.contributorInformation'), ('org.hypercerts.claim.rights'),
  ('org.hypercerts.vocab.tag'), ('org.hypercerts.workscope.tag')
), publishers AS (
  SELECT i, selected,
    CASE WHEN selected THEN 'did:web:actor20.invalid' ELSE 'did:web:author' || i || '.invalid' END AS did,
    CASE WHEN selected THEN 'selected' ELSE 'other' END AS kind
  FROM generate_series(1, 500) AS i
  CROSS JOIN LATERAL (SELECT i % 10 = 0 AS selected) AS sample
), fixtures AS (
  SELECT publishers.*, nsid, '2025-01-01T00:00:00Z' AS stamp,
    'at://' || did || '/' AS repo, 'r' || i AS rkey, 'record' || i AS cid,
    'subject' AS subject_key,
    jsonb_build_object('uri', 'at://did:web:actor20.invalid/org.hypercerts.claim.activity/selected') AS subject
  FROM publishers CROSS JOIN kinds
)
INSERT INTO happyview_records
SELECT repo || nsid || '/' || rkey, did, nsid, rkey,
  (jsonb_build_object('$type', nsid, 'createdAt', stamp) ||
   CASE nsid
     WHEN 'app.certified.badge.definition' THEN jsonb_strip_nulls(jsonb_build_object('badgeType', kind,
       'title', CASE WHEN i % 100 = 7 THEN 'Wetland steward ' ELSE 'Badge ' END || i,
       'description', CASE
         WHEN i = 3 THEN 'Rate %_!\'
         WHEN i % 2 = 0 THEN 'Awarded for restoration in ' || CASE WHEN i % 100 = 0 THEN 'Kenya' ELSE 'Uganda' END
       END))
     WHEN 'app.certified.badge.award' THEN jsonb_build_object(subject_key, did, 'badge',
       jsonb_build_object('uri', repo || 'app.certified.badge.definition/' || rkey, 'cid', cid))
     WHEN 'app.certified.badge.response' THEN jsonb_build_object('response', 'accepted', 'badgeAward',
       jsonb_build_object('uri', repo || 'app.certified.badge.award/' ||
         CASE WHEN selected THEN kind ELSE rkey END, 'cid', cid))
     WHEN 'app.certified.location' THEN jsonb_build_object('locationType', CASE WHEN selected THEN 'point' ELSE 'area' END)
     WHEN 'app.certified.link.evm' THEN jsonb_build_object('address', '0x' || repeat('A', 40))
     WHEN 'org.hypercerts.entity.feature' THEN jsonb_build_object('type', kind)
     WHEN 'org.hypercerts.context.evaluation' THEN jsonb_build_object(subject_key, subject, 'evaluators',
       CASE WHEN i = 499 THEN array_fill(jsonb_build_object('did', did), ARRAY[1001])
            ELSE ARRAY[jsonb_build_object('did', did)] END)
     WHEN 'org.hypercerts.context.acknowledgement' THEN jsonb_build_object(subject_key, CASE WHEN selected THEN subject END)
     WHEN 'org.hypercerts.context.measurement' THEN jsonb_build_object('subjects',
       CASE WHEN selected THEN jsonb_build_array(subject, subject) ELSE '[]'::jsonb END)
     WHEN 'org.hypercerts.context.attachment' THEN jsonb_build_object('subjects', jsonb_build_array(subject, subject),
       'contentType', CASE WHEN selected THEN 'comment' ELSE 'other' END)
     ELSE '{}'::jsonb
   END)::text, cid, stamp, stamp
FROM fixtures;

INSERT INTO hc_validation.invalid_records (uri, cid, collection, errors, lexicon_rev)
SELECT uri, cid, collection, '[]', 'test' FROM happyview_records WHERE cid = 'record500';
ANALYZE;
