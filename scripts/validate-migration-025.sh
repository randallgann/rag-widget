#!/usr/bin/env bash
#
# validate-migration-025.sh — Docker validation for migration 025 (TALKS_INGEST_AGENT P1: the fresh
# columns on talk_metadata). Adapted from validate-migration-023.sh.
#
# ##############################################################################
# # THIS SCRIPT NEVER TOUCHES A REAL DATABASE.                                 #
# #                                                                            #
# # It only ever talks to a DISPOSABLE postgres:15 container named             #
# # `migtest025`, which it creates and destroys itself. It reads no DB env      #
# # vars from the caller, opens no connection to the cluster, and runs no       #
# # kubectl. Migration 025 is applied to production ONLY by the api-service     #
# # init container, at the operator's deploy gate.                              #
# ##############################################################################
#
# What it proves (TALKS_INGEST_AGENT.md §1.5 P1: both orders):
#   0. The baseline init.sql (BASE_REF, default origin/main) is the previous release:
#      it has 024 and lacks 025's columns.
#   1. Convergence: A fresh working-tree init.sql == B baseline init.sql + 025 (psql) ==
#      R baseline init.sql + 001–024 recorded + the COMPILED runner; a second runner pass is
#      a no-op. Also a pg_dump --schema-only of A and B (comments included), normalised.
#   2. Shape: the four nullable columns and their types, the (collection_id, published_at DESC)
#      index, the column comments.
#   3. Seeded upgrade: talk rows written before 025 keep their values and get NULLs; a row with
#      the new values writes and orders by published_at DESC on the index.
#   4. Idempotency: 025 re-applied to a seeded database errors on nothing and rewrites
#      ZERO rows (xmin witnesses).
#   5. Rollback: 025.down drops the columns and the index (pg_dump == baseline, rows kept);
#      025 re-applies and converges on A again.
#
# Usage:
#   npm run build                                  # emits dist/database/migrate.js
#   bash scripts/validate-migration-025.sh

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MIG025="${REPO_ROOT}/database/migrations/025_talk_metadata_fresh.sql"
MIG025_DOWN="${REPO_ROOT}/database/migrations/025_talk_metadata_fresh.down.sql"
INIT_CURRENT="${REPO_ROOT}/database/init.sql"
RUNNER_JS="${REPO_ROOT}/dist/database/migrate.js"
BASE_REF="${BASE_REF:-origin/main}"

CONTAINER="migtest025"
WORKDIR="$(mktemp -d)"
FAILURES=0


cleanup() {
  docker rm -f "${CONTAINER}" >/dev/null 2>&1 || true
  rm -rf "${WORKDIR}"
}
trap cleanup EXIT

pass() { echo "PASS  $*"; }
fail() { echo "FAIL  $*"; FAILURES=$((FAILURES + 1)); }
die()  { echo "FATAL $*" >&2; exit 1; }

psql_db()     { docker exec -i -e PGOPTIONS=-cclient_min_messages=warning "${CONTAINER}" psql -U postgres -d "$1" -v ON_ERROR_STOP=1 -q; }
psql_file()   { psql_db "$1" < "$2" >/dev/null; }
psql_scalar() { docker exec -i -e PGOPTIONS=-cclient_min_messages=warning "${CONTAINER}" psql -U postgres -d "$1" -v ON_ERROR_STOP=1 -tA -c "$2"; }
new_db()      { psql_scalar postgres "DROP DATABASE IF EXISTS $1;" >/dev/null; psql_scalar postgres "CREATE DATABASE $1;" >/dev/null; }

# PASS if the statement succeeds, FAIL otherwise.
expect_ok() {
  local db="$1" label="$2" sql="$3"
  if psql_scalar "${db}" "${sql}" >/dev/null 2>"${WORKDIR}/err"; then pass "${label}"
  else fail "${label} :: $(grep -m1 ERROR "${WORKDIR}/err" | head -c 300 || true)"; fi
}
# PASS if the statement is REJECTED, FAIL if it succeeds.
expect_error() {
  local db="$1" label="$2" sql="$3"
  if psql_scalar "${db}" "${sql}" >/dev/null 2>"${WORKDIR}/err"; then fail "${label} :: statement was ACCEPTED"
  else pass "${label} ($(grep -m1 -o 'violates check constraint "[a-z_]*"' "${WORKDIR}/err" || grep -m1 -o 'ERROR:.*' "${WORKDIR}/err" | head -c 120))"; fi
}

TABLES="'talk_metadata'"

# Columns, constraints and indexes of every table 025 touches, as sorted text.
dump_schema() {
  local db="$1" out="$2"
  psql_scalar "${db}" "COPY (
    SELECT 'col|' || table_name || '|' || column_name || '|' || data_type || '|'
           || COALESCE(character_maximum_length::text,'-') || '|' || is_nullable
           || '|' || COALESCE(column_default,'-')
    FROM information_schema.columns
    WHERE table_schema='public'
      AND table_name IN (${TABLES})
    UNION ALL
    SELECT 'con|' || rel.relname || '|' || con.conname || '|' || pg_get_constraintdef(con.oid)
    FROM pg_constraint con JOIN pg_class rel ON rel.oid = con.conrelid
    WHERE rel.relname IN (${TABLES})
    UNION ALL
    SELECT 'idx|' || tablename || '|' || indexname || '|' || indexdef
    FROM pg_indexes
    WHERE schemaname='public'
      AND tablename IN (${TABLES})
    ORDER BY 1
  ) TO STDOUT;" > "${out}"
}

compare() {
  local label="$1" a="$2" b="$3"
  if diff -u "${a}" "${b}" > "${WORKDIR}/d"; then pass "${label}"
  else fail "${label}"; cat "${WORKDIR}/d"; fi
}

# ---------------------------------------------------------------------------
# 0. Preconditions and the baseline
# ---------------------------------------------------------------------------
for f in "${MIG025}" "${MIG025_DOWN}" "${INIT_CURRENT}"; do
  [ -f "${f}" ] || die "missing ${f}"
done
command -v docker >/dev/null 2>&1 || die "docker is required"
docker ps >/dev/null 2>&1 || die "docker daemon is not running (open -a Docker)"
[ -f "${RUNNER_JS}" ] || die "missing ${RUNNER_JS} — run 'npm run build' first"

BASE_INIT="${WORKDIR}/init.base.sql"
git -C "${REPO_ROOT}" show "${BASE_REF}:database/init.sql" > "${BASE_INIT}" 2>/dev/null \
  || die "cannot read ${BASE_REF}:database/init.sql — order B would be meaningless. Refusing to run."
grep -q "024: sessions go with the channel" "${BASE_INIT}" \
  || die "baseline is the WRONG ERA — it lacks 024 (chat_sessions ON DELETE CASCADE). Refusing to run."
# view_count alone would match videos.view_count; these three names exist only in 025
if grep -qi "views_refreshed_at\|source_playlist_id\|idx_talk_metadata_collection_published" "${BASE_INIT}"; then
  die "baseline is CONTAMINATED — ${BASE_REF}:init.sql already has 025's columns (a FALSE PASS). Refusing to run."
fi
pass "baseline ${BASE_REF}:database/init.sql is the previous release (HAS 024, NO 025 columns)"

# ---------------------------------------------------------------------------
# 1. Disposable Postgres (port published on loopback only, for the compiled runner)
# ---------------------------------------------------------------------------
docker rm -f "${CONTAINER}" >/dev/null 2>&1 || true
docker run -d --rm --name "${CONTAINER}" \
  -e POSTGRES_PASSWORD=test -e POSTGRES_DB=ragwidget \
  -p 127.0.0.1::5432 \
  postgres:15 >/dev/null
echo -n "waiting for postgres"
for _ in $(seq 1 60); do
  if docker exec "${CONTAINER}" pg_isready -U postgres >/dev/null 2>&1; then break; fi
  echo -n "."
  sleep 1
done
echo
docker exec "${CONTAINER}" pg_isready -U postgres >/dev/null 2>&1 || die "postgres never became ready"
for _ in $(seq 1 30); do
  psql_scalar postgres "SELECT 1" >/dev/null 2>&1 && break
  sleep 1
done
HOST_PORT="$(docker port "${CONTAINER}" 5432/tcp | head -1 | sed 's/.*://')"
[ -n "${HOST_PORT}" ] || die "could not resolve the container's published port"

# ---------------------------------------------------------------------------
# 2. Convergence: A (fresh) == B (baseline + 025) == R (baseline + compiled runner)
# ---------------------------------------------------------------------------
new_db base
psql_file base "${BASE_INIT}"
dump_schema base "${WORKDIR}/schema.base"

new_db fresh
psql_file fresh "${INIT_CURRENT}"
dump_schema fresh "${WORKDIR}/schema.fresh"
pass "ORDER A (fresh init.sql): loaded"

new_db upgraded
psql_file upgraded "${BASE_INIT}"
psql_file upgraded "${MIG025}"
dump_schema upgraded "${WORKDIR}/schema.upgraded"
pass "ORDER B (baseline init.sql + 025): applied"

RUNNER_DIR="${WORKDIR}/runner"
mkdir -p "${RUNNER_DIR}/migrations"
cp "${RUNNER_JS}" "${RUNNER_DIR}/migrate.js"
cp "${REPO_ROOT}"/database/migrations/*.sql "${RUNNER_DIR}/migrations/"
# The runner reads only DB_HOST/DB_PORT/DB_USERNAME/DB_PASSWORD/DB_NAME (no dotenv, no
# DATABASE_URL); all five are set to the container here, and it runs from its temp dir.
run_runner() {
  (cd "${RUNNER_DIR}" && NODE_PATH="${REPO_ROOT}/node_modules" \
  DB_HOST=127.0.0.1 DB_PORT="${HOST_PORT}" DB_USERNAME=postgres DB_PASSWORD=test DB_NAME="$1" \
    node "${RUNNER_DIR}/migrate.js" migrate)
}
new_db runner
psql_file runner "${BASE_INIT}"
# The production path: the live database has 001–024 recorded in schema_migrations, so the init
# container's runner applies only 025. Record them the same way here. (Replaying EVERY migration
# over a fresh init.sql fails since 020, independent of 025; see validate-migration-021.sh.)
psql_scalar runner "CREATE TABLE IF NOT EXISTS schema_migrations (version VARCHAR(20) PRIMARY KEY, name VARCHAR(255) NOT NULL, applied_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP);" >/dev/null
for f in "${REPO_ROOT}"/database/migrations/[0-9][0-9][0-9]_*.sql; do
  base="$(basename "${f}" .sql)"
  case "${base}" in *.down) continue ;; esac
  version="${base%%_*}"
  [ "${version}" \< "025" ] || continue
  psql_scalar runner "INSERT INTO schema_migrations (version, name) VALUES ('${version}', '${base#*_}') ON CONFLICT DO NOTHING;" >/dev/null
done
[ "$(psql_scalar runner "SELECT count(*) FROM schema_migrations WHERE version < '025';")" -ge 24 ] \
  && pass "ORDER R: 001–024 recorded as applied (the production database's state)" \
  || fail "ORDER R: could not record 001–024"
if run_runner runner > "${WORKDIR}/runner1.log" 2>&1; then
  pass "ORDER R (baseline init.sql + 001–024 recorded + compiled runner): the pending migration applied"
else
  fail "ORDER R: compiled runner FAILED"; tail -40 "${WORKDIR}/runner1.log"
fi
[ "$(psql_scalar runner "SELECT string_agg(version, ',' ORDER BY version) FROM schema_migrations WHERE version >= '025';")" = "025" ] \
  && pass "ORDER R: the runner applied exactly 025" \
  || fail "ORDER R: the runner applied something other than exactly 025" 
grep -q "025" "${WORKDIR}/runner1.log" \
  && pass "ORDER R: runner log lists 025 as applied" \
  || fail "ORDER R: runner log does not mention 025"
[ "$(psql_scalar runner "SELECT count(*) FROM schema_migrations WHERE version='025';")" = "1" ] \
  && pass "ORDER R: schema_migrations records 025" \
  || fail "ORDER R: schema_migrations has no 025 row"
dump_schema runner "${WORKDIR}/schema.runner"
psql_scalar runner "COPY (SELECT version, name, applied_at FROM schema_migrations ORDER BY version) TO STDOUT;" > "${WORKDIR}/sm1"
if run_runner runner > "${WORKDIR}/runner2.log" 2>&1 && grep -q "up to date" "${WORKDIR}/runner2.log"; then
  pass "ORDER R: second runner pass reports 'up to date'"
else
  fail "ORDER R: second runner pass did not report up to date"; tail -20 "${WORKDIR}/runner2.log"
fi
psql_scalar runner "COPY (SELECT version, name, applied_at FROM schema_migrations ORDER BY version) TO STDOUT;" > "${WORKDIR}/sm2"
compare "ORDER R: schema_migrations unchanged by the second pass" "${WORKDIR}/sm1" "${WORKDIR}/sm2"

compare "CONVERGENCE A==B: fresh init.sql and (baseline init.sql + 025) are schema-identical" \
  "${WORKDIR}/schema.fresh" "${WORKDIR}/schema.upgraded"
compare "CONVERGENCE A==R: fresh init.sql and (baseline init.sql + compiled runner) are schema-identical" \
  "${WORKDIR}/schema.fresh" "${WORKDIR}/schema.runner"
if diff -q "${WORKDIR}/schema.base" "${WORKDIR}/schema.fresh" >/dev/null; then
  fail "HARNESS: fresh schema is identical to the bare baseline — the dump cannot see 025"
else
  pass "HARNESS: the dump distinguishes the baseline from A ($(diff "${WORKDIR}/schema.base" "${WORKDIR}/schema.fresh" | grep -c '^>') new lines)"
fi

# Whole-database pg_dump --schema-only, comments included. pg_dump's per-dump random
# \restrict / \unrestrict tokens (newer pg_dump) are dropped before comparing.
pgdump() { docker exec "${CONTAINER}" pg_dump -U postgres --schema-only --no-owner "$1" \
  | grep -v '^--' | grep -v '^SET \|^SELECT pg_catalog' | grep -v '^\\\(un\)\{0,1\}restrict ' | sed '/^$/d'; }
pgdump fresh > "${WORKDIR}/dump.fresh"
pgdump upgraded > "${WORKDIR}/dump.upgraded"
# A column appended by ALTER TABLE sits last in B; in A it is mirrored the same way (init.sql
# applies the same ALTER at its end), so the dumps match textually.
compare "PG_DUMP A==B: pg_dump --schema-only of fresh and (baseline + 025) is identical" \
  "${WORKDIR}/dump.fresh" "${WORKDIR}/dump.upgraded"

# ---------------------------------------------------------------------------
# 3. Shape
# ---------------------------------------------------------------------------
col() { psql_scalar fresh "SELECT data_type || '|' || is_nullable || '|' || COALESCE(column_default,'-') FROM information_schema.columns WHERE table_name='$1' AND column_name='$2';"; }
expect_col() {
  local got; got="$(col "$1" "$2")"
  [ "${got}" = "$3" ] && pass "$1.$2: ${got}" || fail "$1.$2: expected '$3', got '${got}'"
}
expect_col talk_metadata published_at       "timestamp with time zone|YES|-"
expect_col talk_metadata view_count         "bigint|YES|-"
expect_col talk_metadata views_refreshed_at "timestamp with time zone|YES|-"
expect_col talk_metadata source_playlist_id "text|YES|-"
IDX="$(psql_scalar fresh "SELECT indexdef FROM pg_indexes WHERE indexname='idx_talk_metadata_collection_published';")"
[ "${IDX}" = "CREATE INDEX idx_talk_metadata_collection_published ON public.talk_metadata USING btree (collection_id, published_at DESC)" ] \
  && pass "index: ${IDX}" || fail "index missing or different: '${IDX}'"
for c in published_at view_count views_refreshed_at source_playlist_id; do
  psql_scalar fresh "SELECT col_description('talk_metadata'::regclass, (SELECT attnum FROM pg_attribute WHERE attrelid='talk_metadata'::regclass AND attname='${c}'));" | grep -q "025" \
    && pass "talk_metadata.${c} has its 025 comment" || fail "talk_metadata.${c} has no 025 comment"
done

# ---------------------------------------------------------------------------
# 4. Seeded upgrade and idempotency
# ---------------------------------------------------------------------------
U1='11111111-1111-1111-1111-111111111111'
CH1='c0000000-0000-0000-0000-0000000000c1'
V1='a0000000-0000-0000-0000-0000000000a1'
V2='a0000000-0000-0000-0000-0000000000a2'
new_db seeded
psql_file seeded "${BASE_INIT}"
psql_scalar seeded "INSERT INTO users (id, email, name, auth0_id) VALUES ('${U1}', 'talks@example.invalid', 'Talks', 'auth0|talks');" >/dev/null
psql_scalar seeded "INSERT INTO channels (id, name, user_id) VALUES ('${CH1}', 'Talks', '${U1}');" >/dev/null
psql_scalar seeded "INSERT INTO videos (id, youtube_id, channel_id, title) VALUES ('${V1}', 'aaaaaaaaaa1', '${CH1}', 'Talk one'), ('${V2}', 'aaaaaaaaaa2', '${CH1}', 'Talk two');" >/dev/null
psql_scalar seeded "INSERT INTO talk_metadata (video_id, collection_id, conference, conference_slug, year, speakers) VALUES ('${V1}', '${CH1}', 'PyCon US', 'pycon-us', 2026, '{\"Ada Lovelace\"}');" >/dev/null
if psql_file seeded "${MIG025}" 2>"${WORKDIR}/up1"; then pass "SEEDED: 025 applies over a database with talk rows"
else fail "SEEDED: 025 failed :: $(head -c 300 "${WORKDIR}/up1")"; fi
[ "$(psql_scalar seeded "SELECT conference_slug || '|' || year || '|' || speakers::text || '|' || COALESCE(published_at::text,'null') || '|' || COALESCE(view_count::text,'null') || '|' || COALESCE(views_refreshed_at::text,'null') || '|' || COALESCE(source_playlist_id,'null') FROM talk_metadata WHERE video_id='${V1}';")" = 'pycon-us|2026|{"Ada Lovelace"}|null|null|null|null' ] \
  && pass "SEEDED: the existing row keeps its values and has NULL in the four new columns" || fail "SEEDED: the existing row changed or has non-NULL new columns"
expect_ok seeded "SEEDED: a row with the new values inserts" \
  "INSERT INTO talk_metadata (video_id, collection_id, conference, conference_slug, year, speakers, published_at, view_count, source_playlist_id) VALUES ('${V2}', '${CH1}', 'LangChain Interrupt', 'langchain-interrupt', 2026, '{}', '2026-05-14T16:00:00Z', 1234567890123, 'PLxxxxxxxxxxxx');"
expect_ok seeded "SEEDED: the backfill update writes the CSV values" \
  "UPDATE talk_metadata SET published_at='2026-07-31T23:30:06Z', view_count=724894 WHERE video_id='${V1}';"
[ "$(psql_scalar seeded "SELECT string_agg(conference_slug, ',' ORDER BY published_at DESC) FROM talk_metadata WHERE collection_id='${CH1}';")" = "pycon-us,langchain-interrupt" ] \
  && pass "SEEDED: rows order by published_at DESC" || fail "SEEDED: published_at ordering is wrong"
XMIN_SQL="COPY (SELECT video_id::text, xmin::text FROM talk_metadata ORDER BY 1) TO STDOUT;"
psql_scalar seeded "${XMIN_SQL}" > "${WORKDIR}/xmin1"
if psql_file seeded "${MIG025}" 2>"${WORKDIR}/re1"; then pass "IDEMPOTENT: 025 re-applies without error"
else fail "IDEMPOTENT: re-applying 025 failed :: $(head -c 300 "${WORKDIR}/re1")"; fi
psql_scalar seeded "${XMIN_SQL}" > "${WORKDIR}/xmin2"
compare "IDEMPOTENT: re-applying 025 rewrites zero rows (xmin unchanged)" "${WORKDIR}/xmin1" "${WORKDIR}/xmin2"

# ---------------------------------------------------------------------------
# 5. Rollback and re-apply
# ---------------------------------------------------------------------------
if psql_file seeded "${MIG025_DOWN}" 2>"${WORKDIR}/down1"; then pass "ROLLBACK: 025.down applies"
else fail "ROLLBACK: 025.down failed :: $(head -c 300 "${WORKDIR}/down1")"; fi
dump_schema seeded "${WORKDIR}/schema.down"
compare "ROLLBACK: schema == the baseline (no 025 columns or index left)" "${WORKDIR}/schema.base" "${WORKDIR}/schema.down"
pgdump base > "${WORKDIR}/dump.base"
pgdump seeded > "${WORKDIR}/dump.down"
compare "ROLLBACK: pg_dump --schema-only (comments included) == the baseline" "${WORKDIR}/dump.base" "${WORKDIR}/dump.down"
[ "$(psql_scalar seeded "SELECT count(*) FROM talk_metadata;")" = "2" ] \
  && pass "ROLLBACK: the talk rows survive the rollback" || fail "ROLLBACK: talk rows were lost"
if psql_file seeded "${MIG025}" 2>"${WORKDIR}/reup"; then pass "RE-APPLY: 025 applies again after rollback"
else fail "RE-APPLY: 025 failed after rollback :: $(head -c 300 "${WORKDIR}/reup")"; fi
dump_schema seeded "${WORKDIR}/schema.reup"
compare "RE-APPLY after rollback: schema == fresh init.sql again" "${WORKDIR}/schema.fresh" "${WORKDIR}/schema.reup"

echo
if [ "${FAILURES}" -eq 0 ]; then
  echo "=== ALL CHECKS PASSED — 025 validated: fresh, baseline+psql, baseline+compiled runner, pg_dump, shape, seeded, idempotency, rollback ==="
  exit 0
fi
echo "=== ${FAILURES} CHECK(S) FAILED ==="
exit 1
