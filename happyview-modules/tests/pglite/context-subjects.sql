-- Evaluations and acknowledgements for the subject indexes in migration 007:
-- 12,000 rows per collection. 2,000 share one popular subject; the other
-- 10,000 spread over 6,000 subjects with one or two records each. Every 1,000th
-- evaluation has no subject, which the evaluation Lexicon allows.
-- Evaluators, for the evaluators index in migration 010: each evaluation names
-- its publisher (300 accounts, 40 evaluations each) and a second evaluator,
-- one popular DID for the first 2,000 and otherwise one of 6,000 DIDs with one
-- or two evaluations each.
CREATE TEMP TABLE context_subjects AS
SELECT n, 'did:plc:e' || (n % 300) AS did,
       CASE WHEN n <= 2000 THEN 'at://did:plc:popular/org.hypercerts.claim.activity/1'
            ELSE 'at://did:plc:s' || (n % 6000) || '/org.hypercerts.claim.activity/1' END AS target,
       CASE WHEN n <= 2000 THEN 'did:plc:popular' ELSE 'did:plc:v' || (n % 6000) END AS evaluator,
       to_char(timestamptz '2026-01-01 00:00:00+00' + n * interval '1 second',
               'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS stamp
FROM generate_series(1, 12000) n;

INSERT INTO happyview_records
SELECT 'at://' || did || '/org.hypercerts.context.evaluation/e' || n, did,
       'org.hypercerts.context.evaluation', 'e' || n,
       (jsonb_build_object('summary', 'Evaluation ' || n, 'createdAt', stamp,
                           'evaluators', jsonb_build_array(jsonb_build_object('did', did),
                                                           jsonb_build_object('did', evaluator))) ||
        CASE WHEN n % 1000 = 0 THEN '{}'::jsonb
             ELSE jsonb_build_object('subject', jsonb_build_object('uri', target, 'cid', 'sc')) END)::text,
       'ec', stamp, stamp
FROM context_subjects;

INSERT INTO happyview_records
SELECT 'at://' || did || '/org.hypercerts.context.acknowledgement/a' || n, did,
       'org.hypercerts.context.acknowledgement', 'a' || n,
       jsonb_build_object('subject', jsonb_build_object('uri', target, 'cid', 'sc'),
                          'acknowledged', n % 7 <> 0, 'createdAt', stamp)::text,
       'kc', stamp, stamp
FROM context_subjects;

INSERT INTO hc_validation.invalid_records (uri, cid, collection, errors, lexicon_rev)
SELECT uri, cid, collection, '[]', 'test' FROM happyview_records
WHERE collection IN ('org.hypercerts.context.evaluation', 'org.hypercerts.context.acknowledgement')
  AND rkey IN ('e2001', 'a2001');
ANALYZE;
