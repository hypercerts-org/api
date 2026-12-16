-- Attachments and measurements for the subjects indexes in migration 008:
-- 12,000 rows per collection, each naming one or two subjects in its subjects
-- array. 2,000 name one popular subject; the rest spread over 6,000 subjects
-- with one or two records each, and every third of those also names a second
-- subject from the same range. Every 1,000th record has no subjects array.
CREATE TEMP TABLE context_subject_arrays AS
SELECT n, 'did:plc:m' || (n % 300) AS did,
       to_char(timestamptz '2026-01-01 00:00:00+00' + n * interval '1 second',
               'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS stamp,
       CASE WHEN n % 1000 = 0 THEN '{}'::jsonb
            ELSE jsonb_build_object('subjects',
              jsonb_build_array(jsonb_build_object('uri',
                CASE WHEN n <= 2000 THEN 'at://did:plc:popular/org.hypercerts.claim.activity/1'
                     ELSE 'at://did:plc:s' || (n % 6000) || '/org.hypercerts.claim.activity/1' END,
                'cid', 'sc')) ||
              CASE WHEN n % 3 = 0
                   THEN jsonb_build_array(jsonb_build_object('uri',
                     'at://did:plc:t' || (n % 4000) || '/org.hypercerts.collection/1', 'cid', 'sc'))
                   ELSE '[]'::jsonb END) END AS subjects
FROM generate_series(1, 12000) n;

INSERT INTO happyview_records
SELECT 'at://' || did || '/org.hypercerts.context.attachment/t' || n, did,
       'org.hypercerts.context.attachment', 't' || n,
       (jsonb_build_object('title', 'Attachment ' || n, 'createdAt', stamp,
                           'contentType', CASE WHEN n % 4 = 0 THEN 'comment' ELSE 'evidence' END) ||
        subjects)::text,
       'tc', stamp, stamp
FROM context_subject_arrays;

INSERT INTO happyview_records
SELECT 'at://' || did || '/org.hypercerts.context.measurement/m' || n, did,
       'org.hypercerts.context.measurement', 'm' || n,
       (jsonb_build_object('metric', 'trees planted', 'unit', 'tree', 'value', n::text,
                           'createdAt', stamp) || subjects)::text,
       'mc', stamp, stamp
FROM context_subject_arrays;

INSERT INTO hc_validation.invalid_records (uri, cid, collection, errors, lexicon_rev)
SELECT uri, cid, collection, '[]', 'test' FROM happyview_records
WHERE collection IN ('org.hypercerts.context.attachment', 'org.hypercerts.context.measurement')
  AND rkey IN ('t2001', 'm2001');
ANALYZE;
