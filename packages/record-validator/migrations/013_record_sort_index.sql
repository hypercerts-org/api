-- migrate:no-transaction
-- The chronological lists of the Hypercerts API order by (sort timestamp, URI)
-- within one collection, and continue after a cursor with a row comparison on
-- the same pair. This index serves both, in either direction, so a page reads
-- about limit + 1 entries instead of sorting the collection. Built
-- concurrently, outside a transaction, so HappyView keeps writing while it
-- builds; safe to repeat. Partial on the collections those lists read, so
-- writes to any other collection (likes, posts, ...) do no extra work; a list
-- that filters on one of these collections by literal matches the predicate.
-- A new chronological list on another collection needs a new index.
-- The URI is stored as the expression (uri || ''): the same text in the same
-- order, so pages order and continue by it, but a lookup by URI (uri = ...,
-- uri = ANY (...)) does not match this column and keeps the primary key.
-- With plain uri, PostgreSQL 18 skip-scans this index for such lookups and
-- reads the whole collection. It stays in the index because one account can
-- share one createdAt across thousands of records; without it, every page in
-- such a group sorts the whole group. See
-- 012_record_sort_timestamp.sql and happyview-modules/query-paths.md
-- ("Chronological pages").
CREATE INDEX CONCURRENTLY IF NOT EXISTS hc_record_sort
    ON happyview_records (collection, hc_record_sort_at(record, indexed_at, created_at) DESC, (uri || '') DESC)
    WHERE collection IN (
        'app.certified.actor.organization',
        'app.certified.actor.profile',
        'app.certified.badge.award',
        'app.certified.badge.definition',
        'app.certified.badge.response',
        'app.certified.link.evm',
        'app.certified.location',
        'org.hypercerts.claim.activity',
        'org.hypercerts.claim.contribution',
        'org.hypercerts.claim.contributorInformation',
        'org.hypercerts.claim.rights',
        'org.hypercerts.collection',
        'org.hypercerts.context.acknowledgement',
        'org.hypercerts.context.attachment',
        'org.hypercerts.context.evaluation',
        'org.hypercerts.context.measurement',
        'org.hypercerts.entity.feature',
        'org.hypercerts.funding.receipt',
        'org.hypercerts.vocab.tag',
        'org.hypercerts.workscope.tag'
    );

ANALYZE happyview_records;
