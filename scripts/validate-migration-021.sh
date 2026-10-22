#!/usr/bin/env bash
#
# validate-migration-021.sh — Docker validation for migration 021 (TC2, talk_metadata).
#
# ##############################################################################
# # THIS SCRIPT NEVER TOUCHES A REAL DATABASE.                                 #
# #                                                                            #
# # It only ever talks to a DISPOSABLE postgres:15 container named             #
# # `migtest021`, which it creates and destroys itself. It reads no DB env      #
# # vars from the caller, opens no connection to the cluster, and runs no       #
# # kubectl. Migration 021 is applied to production ONLY by the api-service     #
# # init container, at the operator's deploy gate.                              #
# ##############################################################################
#
# What it proves (TALKS_COLLECTION_PLAN.md §10.2):
#   0. The baseline init.sql (BASE_REF, default origin/main) is the previous release:
#      it has 020 (balance_usd_micros) and lacks talk_metadata.
#   1. Convergence: A fresh working-tree init.sql == B baseline init.sql + 021 (psql) ==
#      R baseline init.sql + the COMPILED runner (dist/database/migrate.js); a second
#      runner pass is a no-op. Also a pg_dump --schema-only of A and B, normalised.
#   2. Shape: the PK, both FKs (ON DELETE CASCADE), NOT NULLs, the speakers default and
#      both indexes (the btree (collection_id, conference_slug, year) and the GIN on speakers).
#   3. Idempotency: 021 re-applied to a seeded database errors on nothing and rewrites
#      ZERO rows (xmin witnesses).
#   4. Cascade: deleting a video removes its talk_metadata row; deleting the collection
#      removes the rest.
#   5. Rollback: 021.down drops the table; 021 re-applies and converges on A again.
#
# Usage:
#   npm run build                                  # emits dist/database/migrate.js
#   bash scripts/validate-migration-021.sh

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MIG021="${REPO_ROOT}/database/migrations/021_talk_metadata.sql"
MIG021_DOWN="${REPO_ROOT}/database/migrations/021_talk_metadata.down.sql"
INIT_CURRENT="${REPO_ROOT}/database/init.sql"
RUNNER_JS="${REPO_ROOT}/dist/database/migrate.js"
BASE_REF="${BASE_REF:-origin/main}"

CONTAINER="migtest021"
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

# Columns, constraints and indexes of every table 021 touches, as sorted text.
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
for f in "${MIG021}" "${MIG021_DOWN}" "${INIT_CURRENT}"; do
  [ -f "${f}" ] || die "missing ${f}"
done
command -v docker >/dev/null 2>&1 || die "docker is required"
docker ps >/dev/null 2>&1 || die "docker daemon is not running (open -a Docker)"
[ -f "${RUNNER_JS}" ] || die "missing ${RUNNER_JS} — run 'npm run build' first"

BASE_INIT="${WORKDIR}/init.base.sql"
git -C "${REPO_ROOT}" show "${BASE_REF}:database/init.sql" > "${BASE_INIT}" 2>/dev/null \
  || die "cannot read ${BASE_REF}:database/init.sql — order B would be meaningless. Refusing to run."
grep -qi "balance_usd_micros" "${BASE_INIT}" \
  || die "baseline is the WRONG ERA — it lacks 020 (balance_usd_micros). Refusing to run."
if grep -qi "talk_metadata" "${BASE_INIT}"; then
  die "baseline is CONTAMINATED — ${BASE_REF}:init.sql already mentions talk_metadata (a FALSE PASS). Refusing to run."
fi
pass "baseline ${BASE_REF}:database/init.sql is the previous release (HAS 020, NO talk_metadata)"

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
# 2. Convergence: A (fresh) == B (baseline + 021) == R (baseline + compiled runner)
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
psql_file upgraded "${MIG021}"
dump_schema upgraded "${WORKDIR}/schema.upgraded"
pass "ORDER B (baseline init.sql + 021): applied"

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
# The production path: the live database has 001–020 recorded in schema_migrations, so the init
# container's runner applies only 021. Record them the same way here. (Replaying EVERY migration
# over a fresh init.sql fails since 020, independent of 021: init.sql seeds users, its 020 section
# writes balance_conversion rows for them, and 016/018 re-create the transaction_type CHECK without
# that type. That is reported separately; it is not what deploys 021.)
psql_scalar runner "CREATE TABLE IF NOT EXISTS schema_migrations (version VARCHAR(20) PRIMARY KEY, name VARCHAR(255) NOT NULL, applied_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP);" >/dev/null
for f in "${REPO_ROOT}"/database/migrations/[0-9][0-9][0-9]_*.sql; do
  base="$(basename "${f}" .sql)"
  case "${base}" in *.down) continue ;; esac
  version="${base%%_*}"
  [ "${version}" \< "021" ] || continue
  psql_scalar runner "INSERT INTO schema_migrations (version, name) VALUES ('${version}', '${base#*_}') ON CONFLICT DO NOTHING;" >/dev/null
done
[ "$(psql_scalar runner "SELECT count(*) FROM schema_migrations WHERE version < '021';")" -ge 20 ] \
  && pass "ORDER R: 001–020 recorded as applied (the production database's state)" \
  || fail "ORDER R: could not record 001–020"
if run_runner runner > "${WORKDIR}/runner1.log" 2>&1; then
  pass "ORDER R (baseline init.sql + 001–020 recorded + compiled runner): the pending migration applied"
else
  fail "ORDER R: compiled runner FAILED"; tail -40 "${WORKDIR}/runner1.log"
fi
[ "$(psql_scalar runner "SELECT string_agg(version, ',' ORDER BY version) FROM schema_migrations WHERE version >= '021';")" = "021" ] \
  && pass "ORDER R: the runner applied exactly 021" \
  || fail "ORDER R: the runner applied something other than exactly 021" 
grep -q "021" "${WORKDIR}/runner1.log" \
  && pass "ORDER R: runner log lists 021 as applied" \
  || fail "ORDER R: runner log does not mention 021"
[ "$(psql_scalar runner "SELECT count(*) FROM schema_migrations WHERE version='021';")" = "1" ] \
  && pass "ORDER R: schema_migrations records 021" \
  || fail "ORDER R: schema_migrations has no 021 row"
dump_schema runner "${WORKDIR}/schema.runner"
psql_scalar runner "COPY (SELECT version, name, applied_at FROM schema_migrations ORDER BY version) TO STDOUT;" > "${WORKDIR}/sm1"
if run_runner runner > "${WORKDIR}/runner2.log" 2>&1 && grep -q "up to date" "${WORKDIR}/runner2.log"; then
  pass "ORDER R: second runner pass reports 'up to date'"
else
  fail "ORDER R: second runner pass did not report up to date"; tail -20 "${WORKDIR}/runner2.log"
fi
psql_scalar runner "COPY (SELECT version, name, applied_at FROM schema_migrations ORDER BY version) TO STDOUT;" > "${WORKDIR}/sm2"
compare "ORDER R: schema_migrations unchanged by the second pass" "${WORKDIR}/sm1" "${WORKDIR}/sm2"

compare "CONVERGENCE A==B: fresh init.sql and (baseline init.sql + 021) are schema-identical" \
  "${WORKDIR}/schema.fresh" "${WORKDIR}/schema.upgraded"
compare "CONVERGENCE A==R: fresh init.sql and (baseline init.sql + compiled runner) are schema-identical" \
  "${WORKDIR}/schema.fresh" "${WORKDIR}/schema.runner"
if diff -q "${WORKDIR}/schema.base" "${WORKDIR}/schema.fresh" >/dev/null; then
  fail "HARNESS: fresh schema is identical to the bare baseline — the dump cannot see 021"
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
compare "PG_DUMP A==B: pg_dump --schema-only of fresh and (baseline + 021) is identical" \
  "${WORKDIR}/dump.fresh" "${WORKDIR}/dump.upgraded"

# ---------------------------------------------------------------------------
# 3. Shape
# ---------------------------------------------------------------------------
[ "$(psql_scalar fresh "SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname='talk_metadata_pkey';")" = "PRIMARY KEY (video_id)" ] \
  && pass "talk_metadata: PRIMARY KEY (video_id)" || fail "talk_metadata: primary key is not (video_id)"
for fk in "FOREIGN KEY (video_id) REFERENCES videos(id) ON DELETE CASCADE" "FOREIGN KEY (collection_id) REFERENCES channels(id) ON DELETE CASCADE"; do
  [ "$(psql_scalar fresh "SELECT count(*) FROM pg_constraint WHERE conrelid='talk_metadata'::regclass AND pg_get_constraintdef(oid)='${fk}';")" = "1" ] \
    && pass "talk_metadata: ${fk}" || fail "talk_metadata: missing ${fk}"
done
[ "$(psql_scalar fresh "SELECT string_agg(column_name, ',' ORDER BY column_name) FROM information_schema.columns WHERE table_name='talk_metadata' AND is_nullable='NO';")" = "collection_id,conference,conference_slug,created_at,speakers,updated_at,video_id,year" ] \
  && pass "talk_metadata: NOT NULL columns are exactly the planned ones (event_label nullable)" \
  || fail "talk_metadata: unexpected NOT NULL set: $(psql_scalar fresh "SELECT string_agg(column_name, ',' ORDER BY column_name) FROM information_schema.columns WHERE table_name='talk_metadata' AND is_nullable='NO';")"
[ "$(psql_scalar fresh "SELECT column_default FROM information_schema.columns WHERE table_name='talk_metadata' AND column_name='speakers';")" = "'{}'::text[]" ] \
  && pass "talk_metadata.speakers defaults to '{}'" || fail "talk_metadata.speakers default is not '{}'"
[ "$(psql_scalar fresh "SELECT indexdef FROM pg_indexes WHERE indexname='idx_talk_metadata_collection_conference_year';")" = "CREATE INDEX idx_talk_metadata_collection_conference_year ON public.talk_metadata USING btree (collection_id, conference_slug, year)" ] \
  && pass "index (collection_id, conference_slug, year)" || fail "index (collection_id, conference_slug, year) missing or different"
[ "$(psql_scalar fresh "SELECT indexdef FROM pg_indexes WHERE indexname='idx_talk_metadata_speakers';")" = "CREATE INDEX idx_talk_metadata_speakers ON public.talk_metadata USING gin (speakers)" ] \
  && pass "GIN index on speakers" || fail "GIN index on speakers missing or different"

# ---------------------------------------------------------------------------
# 4. Seeded upgrade, idempotency and cascade
# ---------------------------------------------------------------------------
U1='11111111-1111-1111-1111-111111111111'
CH1='c0000000-0000-0000-0000-0000000000c1'
V1='a0000000-0000-0000-0000-0000000000a1'
V2='a0000000-0000-0000-0000-0000000000a2'
new_db seeded
psql_file seeded "${BASE_INIT}"
psql_scalar seeded "INSERT INTO users (id, email, name, auth0_id) VALUES ('${U1}', 'talks@example.invalid', 'Talks', 'auth0|talks');" >/dev/null
psql_scalar seeded "INSERT INTO channels (id, name, user_id) VALUES ('${CH1}', 'Conference Talks 2026', '${U1}');" >/dev/null
psql_scalar seeded "INSERT INTO videos (id, youtube_id, title, channel_id) VALUES ('${V1}', 'yt000000001', 'Talk one', '${CH1}'), ('${V2}', 'yt000000002', 'Talk two', '${CH1}');" >/dev/null
if psql_file seeded "${MIG021}" 2>"${WORKDIR}/up1"; then pass "SEEDED: 021 applies over a database with videos"
else fail "SEEDED: 021 failed :: $(head -c 300 "${WORKDIR}/up1")"; fi
expect_ok seeded "SEEDED: a row with speakers, conference and year inserts" \
  "INSERT INTO talk_metadata (video_id, collection_id, conference, conference_slug, year, speakers, event_label) VALUES ('${V1}', '${CH1}', 'PyCon US', 'pycon-us', 2026, ARRAY['Ada Lovelace','Grace Hopper'], NULL), ('${V2}', '${CH1}', 'PyCon US', 'pycon-us', 2026, '{}', 'Day 2');"
expect_error seeded "SEEDED: a row for a video that does not exist is rejected (FK)" \
  "INSERT INTO talk_metadata (video_id, collection_id, conference, conference_slug, year) VALUES ('d0000000-0000-0000-0000-0000000000d1', '${CH1}', 'X', 'x', 2026);"
expect_error seeded "SEEDED: conference is required" \
  "INSERT INTO talk_metadata (video_id, collection_id, conference, conference_slug, year) VALUES ('${V1}', '${CH1}', NULL, 'x', 2026) ON CONFLICT (video_id) DO NOTHING;"
[ "$(psql_scalar seeded "SELECT count(*) FROM talk_metadata WHERE speakers @> ARRAY['Grace Hopper'];")" = "1" ] \
  && pass "SEEDED: the speakers array is searchable by containment" || fail "SEEDED: speakers containment query failed"
psql_scalar seeded "COPY (SELECT video_id, xmin FROM talk_metadata ORDER BY video_id) TO STDOUT;" > "${WORKDIR}/xmin1"
if psql_file seeded "${MIG021}" 2>"${WORKDIR}/re1"; then pass "IDEMPOTENT: 021 re-applies without error"
else fail "IDEMPOTENT: re-applying 021 failed :: $(head -c 300 "${WORKDIR}/re1")"; fi
psql_scalar seeded "COPY (SELECT video_id, xmin FROM talk_metadata ORDER BY video_id) TO STDOUT;" > "${WORKDIR}/xmin2"
compare "IDEMPOTENT: re-applying 021 rewrites zero talk_metadata rows (xmin unchanged)" "${WORKDIR}/xmin1" "${WORKDIR}/xmin2"
psql_scalar seeded "DELETE FROM videos WHERE id='${V1}';" >/dev/null
[ "$(psql_scalar seeded "SELECT count(*) FROM talk_metadata;")" = "1" ] \
  && pass "CASCADE: deleting a video removes its talk_metadata row" || fail "CASCADE: video delete did not cascade"
psql_scalar seeded "DELETE FROM channels WHERE id='${CH1}';" >/dev/null
[ "$(psql_scalar seeded "SELECT count(*) FROM talk_metadata;")" = "0" ] \
  && pass "CASCADE: deleting the collection removes the rest" || fail "CASCADE: collection delete did not cascade"

# ---------------------------------------------------------------------------
# 5. Rollback and re-apply
# ---------------------------------------------------------------------------
if psql_file seeded "${MIG021_DOWN}" 2>"${WORKDIR}/down1"; then pass "ROLLBACK: 021.down applies"
else fail "ROLLBACK: 021.down failed :: $(head -c 300 "${WORKDIR}/down1")"; fi
[ "$(psql_scalar seeded "SELECT to_regclass('public.talk_metadata') IS NULL;")" = "t" ] \
  && pass "ROLLBACK: talk_metadata is gone" || fail "ROLLBACK: talk_metadata still exists"
dump_schema seeded "${WORKDIR}/schema.down"
compare "ROLLBACK: schema == the baseline (no talk_metadata objects left)" "${WORKDIR}/schema.base" "${WORKDIR}/schema.down"
if psql_file seeded "${MIG021}" 2>"${WORKDIR}/reup"; then pass "RE-APPLY: 021 applies again after rollback"
else fail "RE-APPLY: 021 failed after rollback :: $(head -c 300 "${WORKDIR}/reup")"; fi
dump_schema seeded "${WORKDIR}/schema.reup"
compare "RE-APPLY after rollback: schema == fresh init.sql again" "${WORKDIR}/schema.fresh" "${WORKDIR}/schema.reup"

echo
if [ "${FAILURES}" -eq 0 ]; then
  echo "=== ALL CHECKS PASSED — 021 validated: fresh, baseline+psql, baseline+compiled runner, pg_dump, shape, seeded, idempotency, cascade, rollback ==="
  exit 0
fi
echo "=== ${FAILURES} CHECK(S) FAILED ==="
exit 1
