-- migrate:no-transaction
-- Indexes for the Hypercerts API's activity lists and searches by contributor
-- ("activities these accounts contributed to", contributors and
-- involvedActors) on HappyView's table. Built concurrently, outside a
-- transaction, so HappyView keeps writing while they build. Every statement
-- must be safe to repeat: a failed run is retried by the next migrate. See
-- happyview-modules/query-paths.md.
-- A contributor matches a requested DID when its inline identity is that DID,
-- when the identity is an AT-URI whose authority is that DID, or when it links
-- a visible contributorInformation record whose identifier is, or names, that
-- DID. Containment cannot express "the authority of an AT-URI", so small
-- IMMUTABLE functions compute the keys each side is found by, and an index
-- serves each side. Their bodies use only built-in functions, because index
-- maintenance runs with a restricted search_path. Unlike the other indexes,
-- these functions are required: the API's contributor filters call them.

-- The account an identity names: the authority of an AT-URI, any other value
-- unchanged, NULL for NULL or an AT-URI without a path. Only DIDs are looked
-- up, and a DID never starts with at://, so this matches a DID exactly when
-- the value or its AT-URI authority is that DID.
CREATE OR REPLACE FUNCTION hc_identity_account(identity text) RETURNS text
    LANGUAGE sql IMMUTABLE PARALLEL SAFE
    AS $$ SELECT CASE WHEN identity LIKE 'at://%' THEN substring(identity FROM '^at://([^/]+)/') ELSE identity END $$;

-- The keys an activity's contributors array is found by: the account of each
-- inline identity, as hc_identity_account computes it (never an at:// string),
-- and the URI of each linked record with a string cid (always an at:// string,
-- as record URIs are). The two kinds cannot collide, so one GIN index serves
-- both branches. A value that is not an array has no keys.
CREATE OR REPLACE FUNCTION hc_activity_contributor_keys(contributors jsonb) RETURNS text[]
    LANGUAGE sql IMMUTABLE PARALLEL SAFE
    AS $$
  SELECT array_agg(key) FILTER (WHERE key IS NOT NULL)
  FROM jsonb_array_elements(CASE WHEN jsonb_typeof(contributors) = 'array' THEN contributors ELSE '[]'::jsonb END)
       AS contributor(value)
  CROSS JOIN LATERAL (SELECT contributor.value->'contributorIdentity' AS identity) AS contributor_identity
  CROSS JOIN LATERAL (VALUES
    (CASE WHEN identity->>'identity' LIKE 'at://%'
          THEN substring(identity->>'identity' FROM '^at://([^/]+)/') ELSE identity->>'identity' END),
    (CASE WHEN jsonb_typeof(identity->'cid') = 'string' AND identity->>'uri' LIKE 'at://%'
          THEN identity->>'uri' END)
  ) AS keys(key)
$$;

-- Each value as a GIN key. A GIN key must fit in an index page, and a record
-- may hold a contributor value of any length, so a value longer than 2048 bytes
-- becomes 'md5:' and its MD5 digest. Every other value stays unchanged, except
-- one that itself starts with 'md5:', so no stored value can pose as a digest.
-- A requested DID is at most 2048 ASCII bytes and starts with did:, so it is
-- always compared exactly; only two values both longer than that could collide.
CREATE OR REPLACE FUNCTION hc_gin_keys(texts text[]) RETURNS text[]
    LANGUAGE sql IMMUTABLE PARALLEL SAFE
    AS $$
  SELECT array_agg(CASE WHEN octet_length(value) <= 2048 AND value NOT LIKE 'md5:%'
                        THEN value ELSE 'md5:' || md5(value) END)
  FROM unnest(texts) AS value
$$;

-- listActivities and searchActivities contributors and involvedActors: an
-- overlap (&&) of these keys with the requested DIDs and the URIs of the
-- contributorInformation records that name them, both as GIN keys.
CREATE INDEX CONCURRENTLY IF NOT EXISTS hc_activity_contributors
    ON happyview_records USING gin ((hc_gin_keys(hc_activity_contributor_keys(record::jsonb->'contributors'))))
    WHERE collection = 'org.hypercerts.claim.activity';

-- The linked-record branch: contributorInformation records whose identifier is,
-- or names, a requested DID. Equality lookups only (including IN).
CREATE INDEX CONCURRENTLY IF NOT EXISTS hc_contributor_information_identifier
    ON happyview_records USING hash ((hc_identity_account(record::jsonb->>'identifier')))
    WHERE collection = 'org.hypercerts.claim.contributorInformation';

ANALYZE happyview_records;
