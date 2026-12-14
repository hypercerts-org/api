-- Roll back query-indexes.sql in autocommit mode. No HappyView-owned indexes.
DROP INDEX CONCURRENTLY IF EXISTS hc_award_subject_string;
DROP INDEX CONCURRENTLY IF EXISTS hc_award_subject_did;
DROP INDEX CONCURRENTLY IF EXISTS hc_award_subject_uri;
DROP INDEX CONCURRENTLY IF EXISTS hc_award_badge_uri;
DROP INDEX CONCURRENTLY IF EXISTS hc_response_award_uri;
DROP INDEX CONCURRENTLY IF EXISTS hc_receipt_from_did;
DROP INDEX CONCURRENTLY IF EXISTS hc_receipt_from_uri;
DROP INDEX CONCURRENTLY IF EXISTS hc_receipt_to_did;
DROP INDEX CONCURRENTLY IF EXISTS hc_receipt_to_uri;
DROP INDEX CONCURRENTLY IF EXISTS hc_receipt_for_uri;
DROP INDEX CONCURRENTLY IF EXISTS hc_receipt_transaction;
