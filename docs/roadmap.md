# Roadmap: every database on c0mpute, managed from DBML

Anthony, 2026-12-04: "oauth to c0mpute and use this for all my databases. start
with postgres, then add mariadb next to the full hosting vector+gis suite of
c0mpute."

## Phase 1: Postgres (shipped in 0.6.0)

- c0mpute.com `/api/v1/databases` (OAuth scope `db`): create, list, status,
  credentials, delete. The c0mpute cloud node runs `c0mpute db create|destroy`
  under its own key (custodial, like cloud hosting pushes) and reports the app
  id and two Bearer tokens (owner, read-only) back; c0mpute.com seals them.
- The template (c0mpute `plugins/postgres/app`): Postgres 17, pgvector, PostGIS,
  pgRouting, H3, earthdistance, pg_trgm; HTTP SQL door `POST /v1/sql`;
  `DB_RO_TOKEN` runs every statement as the read-only role `c0mpute_ro`.
- dbml.db: Sign in with c0mpute, `/databases`, the editor's Live DB tab, deploy
  (introspect -> diff -> plan -> apply in one transaction -> `_dbml_migrations`),
  pull live -> DBML, SQL console, API + MCP + CLI.

Known limits: HTTP door only (15 s, 5 MiB answers, 700 KiB requests), snapshot
replication (up to 30 s of writes lost on failover), 1 GiB state ceiling, metered
but not yet charged (DIP 0047 phase 3), at most 3 databases per account, one image
site published per database (the cloud node builds the template for each).

## Phase 2: MariaDB as a c0mpute db engine

### c0mpute (DIP 0049, to write)

1. **Template `plugins/mariadb/app`**, the same shape as `plugins/postgres/app`:
   - Image `mariadb:11.4` (LTS) plus Bun, MariaDB listening on 127.0.0.1 only,
     datadir `/data/mysql` on the app's local `--state /data` (never on a
     c0mpute storage mount, same reasoning as DIP 0047).
   - `entrypoint.sh`: root-only setup, `mariadb-install-db` on first start, sizes
     `innodb_buffer_pool_size` (about 50% of the cgroup limit), `max_connections`
     and `tmp_table_size` from the memory limit at every start, so `memory_mb`
     is a vertical scale; `max_statement_time = 12` so a query ends before the
     gateway's 15 s. `innodb_flush_log_at_trx_commit = 1` and
     `sync_binlog = 1`: the snapshot is a crash image, InnoDB recovers it.
   - Door `server.ts` with the same routes and the same two tokens:
     `GET /health`, `GET /v1/info` (version, size, engines, `capabilities`:
     `readOnly`, `readerToken`, `vector`, `gis`), `POST /v1/sql {query, params?,
     readOnly?, maxRows?, timeoutMs?}` via Bun's MySQL client (`new SQL("mysql://...")`),
     multi-statement off by default; a migration script runs as
     `START TRANSACTION; ...; COMMIT;` inside the door (MariaDB DDL auto-commits,
     see "honest gaps"). Read-only = a `c0mpute_ro` user with `SELECT` and
     `SHOW VIEW` only, plus `SET SESSION TRANSACTION READ ONLY`.
   - Vector: MariaDB 11.7+ has `VECTOR(n)` + `VECTOR INDEX` + `VEC_DISTANCE_COSINE`;
     11.4 LTS does not. Ship 11.8 (the vector LTS) so the vector suite matches
     Postgres, and expose the same `/v1/collections` API on it.
   - GIS: MariaDB spatial types (`POINT`, `GEOMETRY ... SRID 4326`) and
     `SPATIAL INDEX`, `ST_Distance_Sphere`; advertise `gis` in capabilities.
2. **CLI**: `c0mpute db create <name> --engine mariadb` (embeds
   `plugins/mariadb/app` like postgres via `include_str!`); `db url`, `db sql`,
   `db status`, `db scale`, `db destroy` unchanged (the door is the same API).
   Secrets: `MARIADB_ROOT_PASSWORD`, `DB_TOKEN`, `DB_RO_TOKEN`.
3. **c0mpute.com**: `POST /api/v1/databases {engine: "mariadb"}` (today it
   answers "only postgres so far"); the cloud node passes `--engine` through
   (`DbSpec.engine`, a new optional field: older nodes never get a mariadb job
   because `MIN_NODE_VERSION` moves with it).
4. **Smoke + failover tests**: `plugins/mariadb/app/smoke.sh` and
   `failover-test.sh` mirroring the Postgres ones (write, snapshot, restore into
   a bigger container, rows and vectors present).

### dbml.db

1. `src/migrate-mysql.js`: `INTROSPECT_SQL` over `information_schema`
   (`COLUMNS`, `STATISTICS`, `KEY_COLUMN_USAGE`, `REFERENTIAL_CONSTRAINTS`,
   `TABLE_CONSTRAINTS`; enums are column types, not named types), `liveToDbml`,
   and `planMigration` emitting MariaDB DDL (`ALTER TABLE ... MODIFY COLUMN`,
   `ADD INDEX`, `ADD CONSTRAINT ... FOREIGN KEY`, `VECTOR INDEX`,
   `SPATIAL INDEX`). dbml.db already exports MySQL SQL (`toSql(dbml, 'mysql')`)
   for new tables; the diff reuses the Postgres planner's structure with a
   dialect object for quoting (backticks), types and statements.
2. `src/migrate.js` picks the planner by the database's `engine`.
3. The UI, API, MCP and CLI stay the same: `engine` shows in lists and
   `create_database` takes `engine: "postgres" | "mariadb"`.

### Honest gaps for MariaDB

- **DDL is not transactional in MariaDB.** A failed step leaves the earlier
  steps applied. The plan runs steps one by one, records each in
  `_dbml_migrations` with its status, and stops at the first failure with the
  exact statement; a re-plan picks up from the live state. Destructive steps
  still need explicit consent.
- Enums are inline column types: adding a value is a `MODIFY COLUMN`.
- Vector and GIS index options differ from pgvector/PostGIS; the DBML-X
  metadata (`metric`, `index`) maps to `VECTOR INDEX ... DISTANCE=cosine|euclidean`.

## Phase 3: the full suite view

One "My databases" page for every engine c0mpute runs and every target DBML-X
already describes:

| Kind | Engine | Hosted on c0mpute | dbml.db today |
|---|---|---|---|
| SQL + vector + GIS | Postgres 17 + pgvector + PostGIS + pgRouting + H3 | yes (phase 1) | deploy, pull, plan, SQL |
| SQL + vector + GIS | MariaDB 11.8 (VECTOR, spatial) | phase 2 | export MySQL DDL |
| Vector collections | the Postgres door's `/v1/collections` (HNSW) | yes | DBML-X `kind: 'vector'` -> pgvector export |
| Vector only | Qdrant, Pinecone | not hosted | DBML-X export (qdrant, pinecone) |
| Documents | MongoDB | not hosted | DBML-X export (mongodb `$jsonSchema`) |

Steps:

1. A schema file in the editor declares its target (`Project { database_type }`
   or per-table `Metadata`), and the Live DB tab only offers databases of a
   matching engine.
2. Vector-only targets on c0mpute: a DBML-X `kind: 'vector'` table deploys as a
   collection on the Postgres door (`POST /v1/collections/:name {dim, metric}`)
   instead of a table; pull lists collections back as DBML-X.
3. If c0mpute adds a document or Qdrant engine (same template + door pattern),
   it slots into the same create/plan/apply flow; until then those stay export
   targets.
4. Billing view: show each database's hourly meter from c0mpute
   (`apps.usage`, DIP 0047 phase 3) next to its status once the meter charges.

## Also next for Postgres

- `postgres://` endpoint (DIP 0047 phase 2: TCP ingress on the primary) so ORMs
  and psql work, and streaming replicas instead of 30 s snapshots.
- Share one prebuilt image site across all databases instead of a build per
  database on the cloud node.
- Scale from the UI (`memory_mb`, `cpus`, copies): c0mpute has `db scale`, the
  API does not expose it yet.
- Rename detection in the planner (today a rename is a drop + add, destructive).
