# Hypercerts API workspace

This repository builds and installs Hypercerts API modules for HappyView. `happyview-modules/manifest.json` is authoritative for included modules. The endpoint explorer in `docs/` is generated from committed Lexicon snapshots; `pnpm docs:sync` refreshes its index, snapshots, and OpenAPI reference from local API sources and pinned dependencies. It does not contact remote Lexicons or HappyView.

## Repository map

- `happyview-modules/` — installer, manifests, Lua handlers, shared tooling, and unit/HTTP tests.
- `packages/api/` — `@hypercerts-org/api`, TypeScript query definitions and types generated from the API's query Lexicons. See [packages/api/README.md](packages/api/README.md).
- `packages/record-validator/` — `@hypercerts-org/record-validator`, a separate worker service that validates indexed Hypercerts records against their Lexicons and records failures. It is deployed on its own, not installed into HappyView. See [packages/record-validator/README.md](packages/record-validator/README.md).
- `docs/` — endpoint explorer, generated OpenAPI reference, Lexicon snapshots, and explorer tests.
- `.changeset/` — release notes and versioning metadata.
- `.github/` — GitHub workflows.
- `.agents/` — repository-specific agent instructions and skills.

## Checks

Use Node 24, as pinned in `.nvmrc` (CI reads the same file). Run from the repository root:

```sh
pnpm install --frozen-lockfile
pnpm check
pnpm build
```

`pnpm check` validates generated handlers, lint, types, API unit tests, endpoint explorer tests, including read-only docs freshness checks, the `@hypercerts-org/api` package, and the record validator's type check and unit tests (its PostgreSQL integration test is separate: `pnpm test:record-validator`, which needs Docker). `pnpm build` refreshes declared Lua bundles, builds the endpoint explorer and builds `@hypercerts-org/api`. These commands do not contact or install to HappyView.

For installed-endpoint HTTP tests, run:

```sh
PSQL_PATH="$(command -v psql)" pnpm test:http
```

This requires Docker Compose, `psql`, and the pinned PostgreSQL and HappyView images already cached locally. Tests use a task-owned disposable project and database; the Compose bridge network permits egress and is not network-level isolation. See [CONTRIBUTING.md](CONTRIBUTING.md) for test requirements and safety details.

## Install to HappyView

Install workspace dependencies first, then run the installer from `happyview-modules/` with an approved HappyView URL and scoped admin token:

```sh
cd happyview-modules
HAPPYVIEW_BASE_URL='https://your-happyview.example' \
HAPPYVIEW_ADMIN_TOKEN='<scoped-admin-token>' \
pnpm install:api
```

Before installing, run the record validator's migrations on HappyView's database: every query hides records listed in `hc_validation.invalid_records`, the `contributors` and `involvedActors` filters call functions from its migration 011, and the installer refuses to run without them when `HYPERCERTS_VALIDATION_DATABASE_URL` (a read-only `postgres://` URL) is set, and only warns otherwise (see [happyview-modules/README.md](happyview-modules/README.md#records-that-fail-validation)). `app.certified.actor.getProfile` and `app.certified.actor.getActor` resolve handles through `https://slingshot.microcosm.blue` unless the HappyView script variable `HYPERCERTS_HANDLE_RESOLVER_URL` is set; the installer neither reads nor writes it (see [happyview-modules/README.md](happyview-modules/README.md#install-a-released-api-bundle)). Conflicting assets stop installation by default; `--override` opts into replacing declared conflicts. The installer sends admin requests and uploads assets, and writes are not rolled back if a later asset fails. Run it only against an explicitly approved target with approved credentials. For tagged-release installation, see [happyview-modules/README.md](happyview-modules/README.md#install-a-released-api-bundle).

## License

Licensed under either [MIT](LICENSE-MIT) or [Apache-2.0](LICENSE-APACHE), at your option.

Unless you explicitly state otherwise, any contribution intentionally submitted for inclusion in the work by you, as defined in the Apache-2.0 license, shall be dual licensed as above, without any additional terms or conditions.

The licenses don't cover the logos (`docs/public/brand/` and `docs/public/favicon.ico`) or the fonts (`docs/public/fonts/`): logos belong to their owners, and each font keeps its own license.

The Lexicon schemas in `docs/sources/lexicons/` that were copied from other projects keep their upstream licenses:

- `app.bsky` and `com.atproto` come from Bluesky's [atproto](https://github.com/bluesky-social/atproto): MIT OR Apache-2.0, Copyright (c) 2022-2026 Bluesky Social PBC, and Contributors.
- `pub.leaflet` comes from [Leaflet](https://github.com/hyperlink-academy/leaflet): MIT, Copyright (c) 2025 Learning Futures Inc.
