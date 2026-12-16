# @hypercerts-org/record-validator

A small worker that checks every indexed `org.hypercerts.*` and `app.certified.*` record against its Lexicon and records the ones that fail.

HappyView keeps storing every record unchanged. This service only reads HappyView's `happyview_records` table and writes its own results to a separate schema, `hc_validation`. The public API reads those results: records listed in `hc_validation.invalid_records` (same `uri` and `cid`) are left out of every query response, and the API installer refuses to install when the table, or the functions of migration 011, are missing. Run this package's `migrate` before installing or upgrading the API. Setting the HappyView script variable `HYPERCERTS_HIDE_INVALID_RECORDS` to `false` turns the filtering off. See the API bundle's README for details.

## What it does

1. **Listens** for PostgreSQL notifications. Two triggers on `happyview_records` send `{v, uri, cid, collection, op}` (never the record body) when a record in our collections is inserted, or updated with a different `cid` **or** a different `record`.
2. **Validates** the current row with the official `@atproto/lex` validator, using the Lexicons from `@hypercerts-org/lexicon` at the same version `packages/api` pins.
3. **Records failures only.** An invalid record gets a row in `hc_validation.invalid_records` (`uri`, `cid`, `collection`, `errors`, `lexicon_rev`, `checked_at`). A record that validates has its failure row removed, so a valid record leaves nothing behind.
4. **Polls as a backup** (default every 30 s) per collection, using HappyView's `(collection, indexed_at)` index. It recovers rows whose `indexed_at` advanced while the worker or its listener was down, and rows that existed before the triggers did. It does **not** see changes that leave `indexed_at` alone (see below): those rely on the notification.
5. **Cleans up** about once a day: failure rows whose record no longer exists in `happyview_records` are deleted (HappyView deletes records from many code paths, so there is no foreign key and no delete trigger).

Only collections starting with `org.hypercerts.` or `app.certified.` are validated. A record in one of those namespaces with no Lexicon in the installed package is logged once per collection and skipped; it is not a failure.

### How it avoids repeat work

- **Identical re-upserts.** The update trigger fires only when `cid` or `record` changed, so re-indexing unchanged content causes no notification and no work. Do not assume `indexed_at` or `cid` always change: HappyView's local saves and several Lua/XRPC/PDS write paths change `record` without bumping `indexed_at` (local saves also keep the `cid`), which is why the trigger compares `record` too.
- **Notifications always re-validate.** The notification path reads the current row and validates it; it never skips on `cid`.
- **Poll overlap.** Because valid records leave no row, the worker keeps an in-memory map of `uri -> sha256(record text)` for what it validated in this process (capped at 50,000) and skips matches only when the poll re-reads rows inside its overlap window. Content, not `cid`, is the key. After a restart it re-validates; validation is CPU-only and cheap. A poll over a collection with no cursor (first run or after a reset) never skips anything.

### Poll cursor and re-checks

`hc_validation.cursor` holds one position per collection: the last `(indexed_at, uri)` seen, stored as HappyView's raw text. Each pass starts `POLL_OVERLAP_MS` (default 60 s) before the cursor and writes the results and the new cursor in one transaction. Writes are idempotent per `uri`.

- **Full re-check:** stop the worker and let it drain, delete the cursors, then start it again. Do not delete cursors under a running worker: a poll already in flight keeps its old positions and its next page write would recreate the cursor, so the re-check would be skipped.

  ```sql
  DELETE FROM hc_validation.cursor;
  ```

  This is the only recovery for a missed notification on a row whose `indexed_at` did not advance. It does not reach rows with `indexed_at IS NULL` (see Known gaps).
- **Lexicon or rules change:** `lexicon_rev` is `<@hypercerts-org/lexicon version>+rules<VALIDATOR_RULES_VERSION>` (for example `2.0.0+rules1`), stored with every failure and cursor. On startup, cursors written under another value are dropped, so a new `@hypercerts-org/lexicon` or a bump of `VALIDATOR_RULES_VERSION` (in `src/validate.ts`; bump it when a code change could alter verdicts) triggers a full re-check automatically. A unit test fails if this package and `packages/api` pin different `@hypercerts-org/lexicon` versions.
- **`indexed_at` formats:** HappyView writes RFC 3339 (`2026-06-01T12:00:00.123+00:00`); older rows can hold PostgreSQL's text form (`2026-06-01 12:00:00.123+00`). Both are read correctly when computing the overlap, and the overlap bound is always written in the RFC 3339 form that new rows use. A from-zero sweep orders and pages by the raw column, so it visits every row with a non-NULL `indexed_at` regardless of format.
- **Known gaps:** the poll only recovers rows whose `indexed_at` advanced past the cursor (minus overlap). Rows changed without an `indexed_at` bump (local edits, some PDS write paths) and rows with `indexed_at IS NULL` (nullable in HappyView; local inserts write NULL) are never reached by the poll; they rely on the notification, and a missed one on a row with a non-NULL `indexed_at` is recovered only by the cursor reset above. A NULL-`indexed_at` row that missed its notification is not recovered by either; fixing that needs a separate NULL-row scan.

## Configuration

| Variable               | Default        | Meaning                                                                                                                                                                                                    |
| ---------------------- | -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`         | required       | The **runtime** role's connection to HappyView's PostgreSQL (see "Two database roles"). Direct, session-level connection (no transaction-mode pooler), because `LISTEN` needs a session.                   |
| `MIGRATE_DATABASE_URL` | `DATABASE_URL` | `migrate` only. Connects as the role that owns `happyview_records` (HappyView's owner role), which creates the schema and triggers. Set it on the pre-deploy step only; the running worker never needs it. |
| `RUNTIME_DB_ROLE`      | unset          | `migrate` only. Name of the existing PostgreSQL role the worker connects as; `migrate` grants it the access below on every run.                                                                            |
| `POLL_INTERVAL_MS`     | `30000`        | Backup poll interval (1000–3600000).                                                                                                                                                                       |
| `POLL_OVERLAP_MS`      | `60000`        | How far before the cursor each poll starts.                                                                                                                                                                |
| `BATCH_SIZE`           | `200`          | Rows per read and per write transaction (1–5000). Bursts and backfills are processed in batches.                                                                                                           |
| `LOG_LEVEL`            | `info`         | `debug`, `info`, `warn` or `error`. JSON lines on stdout.                                                                                                                                                  |
| `PORT`                 | `8080`         | Health endpoint. Railway sets this.                                                                                                                                                                        |

Bad configuration stops the process with a message that names every problem and how to fix it.

## Database changes

`node dist/migrate.js` (after `pnpm build`; Railway runs it as the pre-deploy command):

- applies the SQL files in `migrations/` in order, each in its own transaction, tracked in `hc_validation.migrations` with a checksum. Editing an applied migration is an error; add a new one.
- runs a migration whose first line is `-- migrate:no-transaction` one statement at a time, outside a transaction, and records it only when every statement has succeeded. `CREATE INDEX CONCURRENTLY` needs this. A statement ends with a semicolon at the end of a line, and every statement must be safe to repeat, because a failed run is retried by the next `migrate`. Before retrying `CREATE INDEX CONCURRENTLY IF NOT EXISTS`, `migrate` drops the invalid index a failed build left.
- builds the indexes the Hypercerts API's queries need on `happyview_records` (`002_api_query_indexes.sql`, and the search trigram index in `003_search_trigrams.sql`, which also enables `pg_trgm`, the follow subject indexes in `004_follow_subjects.sql`, the like and repost subject indexes in `005_reaction_subjects.sql`, the profile, organization and badge definition search trigram indexes in `006_name_search_trigrams.sql`, the evaluation and acknowledgement subject indexes in `007_context_subjects.sql`, the attachment and measurement subjects indexes in `008_context_subject_arrays.sql`, the collection items and tags indexes in `009_collection_items_tags.sql`, the evaluation evaluators index in `010_evaluation_evaluators.sql`, the activity contributor indexes and the functions they index and the API calls in `011_activity_contributors.sql`, and the sort timestamp function and partial index of the API's chronological lists in `012_record_sort_timestamp.sql` and `013_record_sort_index.sql`; see the API's [query paths guide](../../happyview-modules/query-paths.md)). They build concurrently, so HappyView keeps writing, but on a large existing table the deploy that first runs this migration takes longer.
- creates schema `hc_validation`, `invalid_records` and `cursor`.
- installs `hc_validation.notify_record()` and the two triggers from `sql/triggers.sql`. This file is **idempotent and runs on every `migrate`**, so a deploy repairs missing triggers. It sets a 5 s `lock_timeout`: if `happyview_records` is locked by a long transaction the deploy fails instead of blocking HappyView writes.

`migrate` connects as `MIGRATE_DATABASE_URL` (or `DATABASE_URL` if unset). That role must own `happyview_records` (or be a superuser), because `CREATE TRIGGER` requires it, and may create schemas; use HappyView's owner role. HappyView must have created `happyview_records` first; otherwise migrate fails with a message saying so. Requires PostgreSQL 14 or newer (`CREATE OR REPLACE TRIGGER`). PostgreSQL only: there is no SQLite or other backend support.

**A HappyView table rebuild drops the triggers.** The worker checks at startup and every 10 minutes, logs a loud warning and reports `triggers.missing` in `/health`, and keeps working on the backup poll alone. Run `node dist/migrate.js` again to reinstall them.

### Two database roles

Run the worker with less power than the migration.

| Role                              | Used by                                            | Needs                                                                                                                                                                             |
| --------------------------------- | -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Migrate role (HappyView's owner)  | `node dist/migrate.js`, via `MIGRATE_DATABASE_URL` | Owns `happyview_records`, can create the `hc_validation` schema, tables, function and triggers.                                                                                   |
| Runtime role (new, plain `LOGIN`) | `node dist/main.js`, via `DATABASE_URL`            | `SELECT` on `happyview_records`; `SELECT, INSERT, UPDATE, DELETE` on `hc_validation.invalid_records` and `hc_validation.cursor`; `USAGE` on schema `hc_validation`. Nothing else. |

Create the runtime role once (`CREATE ROLE validator LOGIN PASSWORD '…'`), set `RUNTIME_DB_ROLE=validator` on the pre-deploy step, and `migrate` applies exactly those grants each run. The trigger function runs as whoever writes to `happyview_records`: if that is a role other than the migrate role, give it `USAGE` on schema `hc_validation`.

## Running

One instance only. At startup the worker takes a PostgreSQL advisory lock; a second instance waits as `standby` (health stays 200) and takes over if the first exits. Notifications and the poll share one queue, and the poll enqueues one page (read, validate, write) at a time, so a notification waits at most one page behind a running poll. At most 20,000 notified URIs are held (buffered or queued); beyond that new ones are dropped with a single warning and an immediate extra poll finds what it can. The poll does not see edits that leave `indexed_at` alone (see Known gaps), so such dropped notifications are only recovered by a cursor reset. Listener connection loss is retried with backoff (1 s up to 30 s) and triggers an immediate poll on reconnect. `SIGTERM` stops intake, finishes in-flight work (10 s limit) and releases the lock. **Every write (failures, cursors, cursor resets, orphan cleanup) runs on the same connection that holds the advisory lock**, so the lock covers each transaction and a lost lock aborts the write: a stale worker cannot commit over the new owner. If that connection is lost, the worker stops at once without draining: queued work is dropped and the process exits with code 1 (the platform restarts it). A loss during shutdown also stops all writes. Reads use a separate pool. Limit: a worker that is frozen but still connected keeps the lock until PostgreSQL drops its session.

`GET /health` returns JSON: `status` (`ok`, `degraded`, `unhealthy`), `role` (`starting`, `standby`, `active`, `stopping`), `listener` state and reconnect count, `pending` notifications, `poll.lagMs` (time since a poll pass last reached the end of every collection), `poll.lastError` (a generic message; the database error is in the logs only, because `/health` is unauthenticated), `triggers.missing`, `lexiconRev`. HTTP 503 when the worker is stopping or no poll pass has finished for three poll intervals (at least 60 s), counted from when the worker became active until the first pass succeeds; `degraded` (still 200) when the listener is down, triggers are missing or the last poll failed.

Look at failures with:

```sql
SELECT collection, count(*) FROM hc_validation.invalid_records GROUP BY 1 ORDER BY 2 DESC;
SELECT uri, errors FROM hc_validation.invalid_records WHERE collection = 'org.hypercerts.claim.activity' LIMIT 5;
```

## Deploy (Railway)

The service is declared in [`.railway/railway.ts`](../../.railway/railway.ts) with Railway Infrastructure as Code, as the **named partial** `record-validator`. It sets the Dockerfile build (`packages/record-validator/Dockerfile`, context = repository root), `watchPatterns`, pre-deploy and start commands, health check, restart policy `ALWAYS` and one replica. `DATABASE_URL` is set per environment to a Railway reference to HappyView's database (`${{api-db-<environment>.DATABASE_URL}}`; production, staging and test are mapped in `ENVIRONMENTS`), so new environments need no manual `DATABASE_URL`. Each environment deploys from the same branch as its API: test from `main`, staging from `staging`, production from `production`. For now it connects as HappyView's owner role. Planning fails with a clear error in an environment that is not mapped. `MIGRATE_DATABASE_URL` and `RUNTIME_DB_ROLE` are `preserve()`: set them in the dashboard only if needed. With `MIGRATE_DATABASE_URL` unset, migrate uses `DATABASE_URL`. `pnpm check` typechecks the file.

A named partial only manages the resources it declares, so applying it cannot touch other services. Never remove the `partial` export and never run a whole-project apply from this repository.

Run from the repository root, with the CLI linked to the right project and environment (`railway link`):

```sh
railway config plan
railway config apply
```

Read the plan before applying. The service name in the file (`record-validator`) must match the service name in Railway.

**First apply (cutover from `railway.toml`).** Railway refuses to plan a service whose Config File path is still set. In the service settings, clear the Config File path (it was `/packages/record-validator/railway.toml`), then plan and apply. Clearing the path does not redeploy; the next deploy stops reading the old file. `railway.toml` has been removed from the repository, so clear the path before the next deploy of a commit without it.

Suggested rollout: deploy against Test, let the first full sweep finish, review `invalid_records` for false positives, then Staging and Production. Only after that should any API filtering be designed.

## Development

```sh
pnpm --filter @hypercerts-org/record-validator check   # typecheck + unit tests (also part of `pnpm check`)
pnpm test:record-validator                              # integration test, needs Docker
```

The integration test builds the package, starts a disposable PostgreSQL with Docker Compose under a random project name (tmpfs data, loopback port), creates a table matching HappyView's `happyview_records`, runs `dist/migrate.js` twice, runs the tests, and removes only that Compose project. It reuses the HTTP runner's Docker isolation checks (`happyview-modules/tooling/task-compose.js`: local Docker only, fresh project, loopback port, label-checked teardown). The tests never read `DATABASE_URL`: the runner passes `RECORD_VALIDATOR_TEST_DATABASE_URL` plus an owner token it writes into the container, and the tests refuse to run SQL against any database without that token. It uses the same PostgreSQL image digest as the HTTP tests; set `RECORD_VALIDATOR_TEST_POSTGRES_IMAGE` to use another image already cached locally.
