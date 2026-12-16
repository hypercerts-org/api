-- Activities and contributor-information records for the contributor indexes
-- in migration 011: 12,000 activities from 300 publishers (did:plc:a0 to
-- did:plc:a299, 40 each). Each names an inline contributor DID: one popular
-- DID for the first 2,000, otherwise one of 6,000 DIDs (did:plc:m0 to
-- did:plc:m5999) with one or two activities each. Every third also names an
-- AT-URI identity in one of 6,000 accounts (did:plc:u0 to did:plc:u5999), and
-- every fifth links the contributorInformation record of one of 3,000 accounts
-- (did:plc:k0 to did:plc:k2999), four activities each. That record's identifier
-- is did:plc:l<m>, or an AT-URI in that account for odd m. Every 1,000th
-- activity has no contributors.
CREATE TEMP TABLE activity_contributors AS
SELECT n, 'did:plc:a' || (n % 300) AS did,
       to_char(timestamptz '2026-01-01 00:00:00+00' + n * interval '1 second',
               'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS stamp
FROM generate_series(1, 12000) n;

INSERT INTO happyview_records
SELECT 'at://did:plc:k' || m || '/org.hypercerts.claim.contributorInformation/self', 'did:plc:k' || m,
       'org.hypercerts.claim.contributorInformation', 'self',
       jsonb_build_object('displayName', 'Contributor ' || m, 'createdAt', '2025-12-01T00:00:00Z',
         'identifier', CASE WHEN m % 2 = 1
                            THEN 'at://did:plc:l' || m || '/app.certified.actor.profile/self'
                            ELSE 'did:plc:l' || m END)::text,
       'ic' || m, '2025-12-01T00:00:00Z', '2025-12-01T00:00:00Z'
FROM generate_series(0, 2999) m;

INSERT INTO happyview_records
SELECT 'at://' || did || '/org.hypercerts.claim.activity/a' || n, did, 'org.hypercerts.claim.activity', 'a' || n,
       (jsonb_build_object('title', 'Activity ' || n, 'shortDescription', 'Contributor fixture',
                           'createdAt', stamp) ||
        CASE WHEN n % 1000 = 0 THEN '{}'::jsonb ELSE jsonb_build_object('contributors',
          jsonb_build_array(jsonb_build_object('contributorIdentity', jsonb_build_object('identity',
            CASE WHEN n <= 2000 THEN 'did:plc:popular' ELSE 'did:plc:m' || (n % 6000) END),
            'contributionWeight', '1')) ||
          CASE WHEN n % 3 = 0
               THEN jsonb_build_array(jsonb_build_object('contributorIdentity', jsonb_build_object('identity',
                 'at://did:plc:u' || (n % 6000) || '/app.certified.actor.profile/self')))
               ELSE '[]'::jsonb END ||
          CASE WHEN n % 5 = 0
               THEN jsonb_build_array(jsonb_build_object('contributorIdentity', jsonb_build_object(
                 'uri', 'at://did:plc:k' || (n % 3000) || '/org.hypercerts.claim.contributorInformation/self',
                 'cid', 'ic' || (n % 3000))))
               ELSE '[]'::jsonb END) END)::text,
       'ac' || n, stamp, stamp
FROM activity_contributors;

INSERT INTO hc_validation.invalid_records (uri, cid, collection, errors, lexicon_rev)
SELECT uri, cid, collection, '[]', 'test' FROM happyview_records
WHERE collection = 'org.hypercerts.claim.activity' AND rkey = 'a2001';
ANALYZE;
