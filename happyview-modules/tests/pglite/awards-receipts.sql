-- Badge awards, responses and receipts for the indexes in migration 002:
-- 12,000 rows per indexed collection across 4,000 subjects.
-- Each subject appears as a bare DID, typed DID and strong ref.
CREATE TEMP TABLE subjects AS
SELECT n, 'did:plc:s' || (n % 4000) AS did,
       'at://did:plc:s' || (n % 4000) || '/org.hypercerts.collection/1' AS target,
       'at://did:plc:i/app.certified.badge.award/' || n AS award
FROM generate_series(1, 12000) n;

INSERT INTO happyview_records
SELECT award, 'did:plc:i', 'app.certified.badge.award', n,
       jsonb_build_object(
           'badge', jsonb_build_object('uri', 'at://did:plc:i/app.certified.badge.definition/' || (n % 2000), 'cid', 'bc'),
           'subject', CASE n % 3 WHEN 0 THEN to_jsonb(did)
              WHEN 1 THEN jsonb_build_object('$type','app.certified.defs#did','did',did)
              ELSE jsonb_build_object('uri',target) END
       )::text, 'ac', '2026-01-01', '2026-01-01'
FROM subjects;

INSERT INTO happyview_records
SELECT 'response' || n, did, 'app.certified.badge.response', n,
       jsonb_build_object('badgeAward',jsonb_build_object('uri',award,'cid','ac'),
                          'response','accepted')::text, 'rc', '2026-01-02', '2026-01-02'
FROM subjects;

INSERT INTO happyview_records
SELECT 'at://did:plc:i/app.certified.badge.definition/' || n, 'did:plc:i',
       'app.certified.badge.definition', n, '{}', 'bc', '2026-01-01', '2026-01-01'
FROM generate_series(0, 1999) n;

INSERT INTO happyview_records
SELECT 'receipt' || n, 'did:plc:i', 'org.hypercerts.funding.receipt', n,
       jsonb_build_object('from', party, 'to', party, 'for', jsonb_build_object('uri',target),
                          'transactionId', 'tx' || n)::text, 'fc', '2026-01-01', '2026-01-01'
FROM (SELECT *, CASE WHEN n % 3 = 0 THEN jsonb_build_object('$type','app.certified.defs#did','did',did)
               ELSE jsonb_build_object('$type','com.atproto.repo.strongRef','uri',target) END AS party
      FROM subjects) parties;

INSERT INTO hc_validation.invalid_records (uri, cid, collection, errors, lexicon_rev)
SELECT uri, cid, collection, '[]', 'test' FROM happyview_records WHERE rkey = '2001';
ANALYZE;
