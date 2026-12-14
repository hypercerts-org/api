-- 500 records per collection. Every tenth record matches the selective
-- filters; the final match is hidden. Repeated subjects must count once.
WITH kinds(nsid) AS (VALUES
  ('app.certified.badge.definition'), ('app.certified.badge.response'), ('app.certified.badge.award'),
  ('app.certified.location'), ('app.certified.link.evm'),
  ('org.hypercerts.context.attachment'), ('org.hypercerts.context.acknowledgement'),
  ('org.hypercerts.context.measurement'), ('org.hypercerts.context.evaluation'),
  ('org.hypercerts.entity.feature'), ('org.hypercerts.claim.contribution'),
  ('org.hypercerts.claim.contributorInformation'), ('org.hypercerts.claim.rights'),
  ('org.hypercerts.vocab.tag'), ('org.hypercerts.workscope.tag')
), fixtures AS (
  SELECT nsid, i, selected, '2025-01-01T00:00:00Z' AS stamp,
    CASE WHEN selected THEN 'did:web:actor20.invalid' ELSE 'did:web:author' || i || '.invalid' END AS did,
    CASE WHEN selected THEN 'selected' ELSE 'other' END AS kind,
    jsonb_build_object('uri', 'at://did:web:actor20.invalid/org.hypercerts.claim.activity/selected') AS subject
  FROM kinds CROSS JOIN generate_series(1, 500) AS i
  CROSS JOIN LATERAL (SELECT i % 10 = 0 AS selected) AS sample
)
INSERT INTO happyview_records
SELECT 'at://' || did || '/' || nsid || '/r' || i, did, nsid, 'r' || i,
  (jsonb_build_object('$type', nsid, 'createdAt', stamp) ||
   CASE nsid
     WHEN 'app.certified.badge.definition' THEN jsonb_build_object('badgeType', kind)
     WHEN 'app.certified.badge.award' THEN jsonb_build_object('subject', did, 'badge',
       jsonb_build_object('uri', 'at://' || did || '/app.certified.badge.definition/r' || i, 'cid', 'record' || i))
     WHEN 'app.certified.badge.response' THEN jsonb_build_object('response', 'accepted', 'badgeAward',
       jsonb_build_object('uri', 'at://' || did || '/app.certified.badge.award/' ||
         CASE WHEN selected THEN kind ELSE 'r' || i END, 'cid', 'record' || i))
     WHEN 'app.certified.location' THEN jsonb_build_object('locationType', CASE WHEN selected THEN 'point' ELSE 'area' END)
     WHEN 'app.certified.link.evm' THEN jsonb_build_object('address', '0x' || repeat('A', 40))
     WHEN 'org.hypercerts.entity.feature' THEN jsonb_build_object('type', kind)
     WHEN 'org.hypercerts.context.evaluation' THEN jsonb_build_object('subject', subject, 'evaluators',
       CASE WHEN i = 499 THEN array_fill(jsonb_build_object('did', did), ARRAY[1001])
            ELSE ARRAY[jsonb_build_object('did', did)] END)
     WHEN 'org.hypercerts.context.acknowledgement' THEN jsonb_build_object('subject', CASE WHEN selected THEN subject END)
     WHEN 'org.hypercerts.context.measurement' THEN jsonb_build_object('subjects',
       CASE WHEN selected THEN jsonb_build_array(subject, subject) ELSE '[]'::jsonb END)
     WHEN 'org.hypercerts.context.attachment' THEN jsonb_build_object('subjects', jsonb_build_array(subject, subject),
       'contentType', CASE WHEN selected THEN 'comment' ELSE 'other' END)
     ELSE '{}'::jsonb
   END)::text, 'record' || i, stamp, stamp
FROM fixtures;

INSERT INTO hc_validation.invalid_records
SELECT uri, cid, collection FROM happyview_records WHERE cid = 'record500';
ANALYZE;
