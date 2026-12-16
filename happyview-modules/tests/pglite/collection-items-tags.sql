-- Collections for the items and tags indexes in migration 009: 12,000 rows.
-- Items: 2,000 collections name one popular item; the rest spread over 6,000
-- items with one or two collections each, and every third also names a
-- second item from another range. Tags: every collection has one of 3,000
-- tags (p0 to p2999, four collections each), every second one the common tag
-- and the first 2,000 the popular tag. Every 1,000th collection has neither
-- array.
CREATE TEMP TABLE collection_items_tags AS
SELECT n, 'did:plc:c' || (n % 300) AS did,
       to_char(timestamptz '2026-01-01 00:00:00+00' + n * interval '1 second',
               'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS stamp
FROM generate_series(1, 12000) n;

INSERT INTO happyview_records
SELECT 'at://' || did || '/org.hypercerts.collection/c' || n, did, 'org.hypercerts.collection', 'c' || n,
       (jsonb_build_object('title', 'Collection ' || n, 'createdAt', stamp, 'type', 'project') ||
        CASE WHEN n % 1000 = 0 THEN '{}'::jsonb ELSE jsonb_build_object(
          'items',
            jsonb_build_array(jsonb_build_object('itemIdentifier', jsonb_build_object('uri',
              CASE WHEN n <= 2000 THEN 'at://did:plc:popular/org.hypercerts.claim.activity/1'
                   ELSE 'at://did:plc:i' || (n % 6000) || '/org.hypercerts.claim.activity/1' END,
              'cid', 'ic'), 'itemWeight', '1')) ||
            CASE WHEN n % 3 = 0
                 THEN jsonb_build_array(jsonb_build_object('itemIdentifier', jsonb_build_object('uri',
                   'at://did:plc:j' || (n % 4000) || '/org.hypercerts.collection/1', 'cid', 'ic')))
                 ELSE '[]'::jsonb END,
          'tags',
            jsonb_build_array(jsonb_build_object('uri',
              'at://did:plc:tagger/org.hypercerts.vocab.tag/p' || (n % 3000), 'cid', 'tc')) ||
            CASE WHEN n % 2 = 0
                 THEN jsonb_build_array(jsonb_build_object('uri',
                   'at://did:plc:tagger/org.hypercerts.vocab.tag/common', 'cid', 'tc'))
                 ELSE '[]'::jsonb END ||
            CASE WHEN n <= 2000
                 THEN jsonb_build_array(jsonb_build_object('uri',
                   'at://did:plc:tagger/org.hypercerts.vocab.tag/popular', 'cid', 'tc'))
                 ELSE '[]'::jsonb END) END)::text,
       'cc' || n, stamp, stamp
FROM collection_items_tags;

INSERT INTO hc_validation.invalid_records (uri, cid, collection, errors, lexicon_rev)
SELECT uri, cid, collection, '[]', 'test' FROM happyview_records
WHERE collection = 'org.hypercerts.collection' AND rkey = 'c2001';
ANALYZE;
