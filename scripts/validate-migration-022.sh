#!/usr/bin/env bash
#
# validate-migration-022.sh — Docker validation for migration 022 (#51, collection_query_events
# gains `source` and the 'refused' outcome).
#
# ##############################################################################
# # THIS SCRIPT NEVER TOUCHES A REAL DATABASE.                                 #
# #                                                                            #
# # It only ever talks to a DISPOSABLE postgres:15 container named             #
# # `migtest022`, which it creates and destroys itself. It reads no DB env      #
# # vars from the caller, opens no connection to the cluster, and runs no       #
# # kubectl. Migration 022 is applied to production ONLY by the api-service     #
# # init container, at the operator's deploy gate (on the owner's word).        #
# ##############################################################################
#
# What it proves (ISSUE_51_PUBLIC_TALKS_SEARCH_PAGE.md §1.2.5):
#   0. The baseline init.sql (BASE_REF, default origin/main) is the previous release:
#      it has 021 (talk_metadata) and no 022.
#   1. Convergence: A fresh working-tree init.sql == B baseline init.sql + 022 (psql) ==
#      R baseline init.sql + the COMPILED runner with 001-021 recorded (the production
#      state), which applies exactly 022; a second runner pass is a no-op. Also a
#      pg_dump --schema-only of A and B, normalised.
#   2. Shape: source TEXT NOT NULL DEFAULT 'v1' with its CHECK ('v1','web'); the outcome
#      CHECK adds 'refused'; the (source, created_at) index.
#   3. Seeded upgrade: existing rows become source 'v1' and re-applying rewrites none (xmin);
#      an insert naming no source (every /v1 writer) gets 'v1'; 'web' and 'refused' insert;
#      an unknown source or outcome is rejected; GROUP BY source, outcome counts each kind.
#   4. Rollback: 022.down REFUSES while web or refused rows exist; once they are removed it
#      restores the baseline schema and keeps the v1 rows; 022 re-applies and converges on A.
#   5. Full replay (informational, #45): fresh init.sql + the runner replaying EVERY
#      migration, for the baseline and for this tree. It is a known pre-existing failure
#      (016/018 vs init.sql's seeded rows, since 020); the check is that 022 does not change
#      whether or where it fails.
#
# Usage:
#   npm run build                                  # emits dist/database/migrate.js
#   bash scripts/validate-migration-022.sh

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MIG022="${REPO_ROOT}/database/migrations/022_query_events_source.sql"
MIG022_DOWN="${REPO_ROOT}/database/migrations/022_query_events_source.down.sql"
INIT_CURRENT="${REPO_ROOT}/database/init.sql"
RUNNER_JS="${REPO_ROOT}/dist/database/migrate.js"
BASE_REF="${BASE_REF:-origin/main}"

CONTAINER="migtest022"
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

TABLES="'collection_query_events'"

# Columns, constraints and indexes of every table 022 touches, as sorted text.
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
for f in "${MIG022}" "${MIG022_DOWN}" "${INIT_CURRENT}"; do
  [ -f "${f}" ] || die "missing ${f}"
done
command -v docker >/dev/null 2>&1 || die "docker is required"
docker ps >/dev/null 2>&1 || die "docker daemon is not running (open -a Docker)"
[ -f "${RUNNER_JS}" ] || die "missing ${RUNNER_JS} — run 'npm run build' first"

BASE_INIT="${WORKDIR}/init.base.sql"
git -C "${REPO_ROOT}" show "${BASE_REF}:database/init.sql" > "${BASE_INIT}" 2>/dev/null \
  || die "cannot read ${BASE_REF}:database/init.sql — order B would be meaningless. Refusing to run."
grep -qi "talk_metadata" "${BASE_INIT}" \
  || die "baseline is the WRONG ERA — it lacks 021 (talk_metadata). Refusing to run."
if grep -qi "collection_query_events_source_check" "${BASE_INIT}"; then
  die "baseline is CONTAMINATED — ${BASE_REF}:init.sql already has 022 (a FALSE PASS). Refusing to run."
fi
pass "baseline ${BASE_REF}:database/init.sql is the previous release (HAS 021, NO 022)"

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
# 2. Convergence: A (fresh) == B (baseline + 022) == R (baseline + compiled runner)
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
psql_file upgraded "${MIG022}"
dump_schema upgraded "${WORKDIR}/schema.upgraded"
pass "ORDER B (baseline init.sql + 022): applied"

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
# The production path: the live database has 001–021 recorded in schema_migrations, so the init
# container's runner applies only 022. Record them the same way here. (A full replay over a fresh
# init.sql is section 6: a known pre-existing failure, #45.)
psql_scalar runner "CREATE TABLE IF NOT EXISTS schema_migrations (version VARCHAR(20) PRIMARY KEY, name VARCHAR(255) NOT NULL, applied_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP);" >/dev/null
for f in "${REPO_ROOT}"/database/migrations/[0-9][0-9][0-9]_*.sql; do
  base="$(basename "${f}" .sql)"
  case "${base}" in *.down) continue ;; esac
  version="${base%%_*}"
  [ "${version}" \< "022" ] || continue
  psql_scalar runner "INSERT INTO schema_migrations (version, name) VALUES ('${version}', '${base#*_}') ON CONFLICT DO NOTHING;" >/dev/null
done
[ "$(psql_scalar runner "SELECT count(*) FROM schema_migrations WHERE version < '022';")" -ge 21 ] \
  && pass "ORDER R: 001–021 recorded as applied (the production database's state)" \
  || fail "ORDER R: could not record 001–021"
if run_runner runner > "${WORKDIR}/runner1.log" 2>&1; then
  pass "ORDER R (baseline init.sql + 001–021 recorded + compiled runner): the pending migration applied"
else
  fail "ORDER R: compiled runner FAILED"; tail -40 "${WORKDIR}/runner1.log"
fi
[ "$(psql_scalar runner "SELECT string_agg(version, ',' ORDER BY version) FROM schema_migrations WHERE version >= '022';")" = "022" ] \
  && pass "ORDER R: the runner applied exactly 022" \
  || fail "ORDER R: the runner applied something other than exactly 022" 
grep -q "022" "${WORKDIR}/runner1.log" \
  && pass "ORDER R: runner log lists 022 as applied" \
  || fail "ORDER R: runner log does not mention 022"
[ "$(psql_scalar runner "SELECT count(*) FROM schema_migrations WHERE version='022';")" = "1" ] \
  && pass "ORDER R: schema_migrations records 022" \
  || fail "ORDER R: schema_migrations has no 022 row"
dump_schema runner "${WORKDIR}/schema.runner"
psql_scalar runner "COPY (SELECT version, name, applied_at FROM schema_migrations ORDER BY version) TO STDOUT;" > "${WORKDIR}/sm1"
if run_runner runner > "${WORKDIR}/runner2.log" 2>&1 && grep -q "up to date" "${WORKDIR}/runner2.log"; then
  pass "ORDER R: second runner pass reports 'up to date'"
else
  fail "ORDER R: second runner pass did not report up to date"; tail -20 "${WORKDIR}/runner2.log"
fi
psql_scalar runner "COPY (SELECT version, name, applied_at FROM schema_migrations ORDER BY version) TO STDOUT;" > "${WORKDIR}/sm2"
compare "ORDER R: schema_migrations unchanged by the second pass" "${WORKDIR}/sm1" "${WORKDIR}/sm2"

compare "CONVERGENCE A==B: fresh init.sql and (baseline init.sql + 022) are schema-identical" \
  "${WORKDIR}/schema.fresh" "${WORKDIR}/schema.upgraded"
compare "CONVERGENCE A==R: fresh init.sql and (baseline init.sql + compiled runner) are schema-identical" \
  "${WORKDIR}/schema.fresh" "${WORKDIR}/schema.runner"
if diff -q "${WORKDIR}/schema.base" "${WORKDIR}/schema.fresh" >/dev/null; then
  fail "HARNESS: fresh schema is identical to the bare baseline — the dump cannot see 022"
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
compare "PG_DUMP A==B: pg_dump --schema-only of fresh and (baseline + 022) is identical" \
  "${WORKDIR}/dump.fresh" "${WORKDIR}/dump.upgraded"

# ---------------------------------------------------------------------------
# 3. Shape
# ---------------------------------------------------------------------------
[ "$(psql_scalar fresh "SELECT data_type || '|' || is_nullable || '|' || column_default FROM information_schema.columns WHERE table_name='collection_query_events' AND column_name='source';")" = "text|NO|'v1'::text" ] \
  && pass "source: TEXT NOT NULL DEFAULT 'v1'" || fail "source column is not TEXT NOT NULL DEFAULT 'v1'"
[ "$(psql_scalar fresh "SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname='collection_query_events_source_check';")" = "CHECK ((source = ANY (ARRAY['v1'::text, 'web'::text])))" ] \
  && pass "source CHECK ('v1','web')" || fail "source CHECK missing or different"
[ "$(psql_scalar fresh "SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname='collection_query_events_outcome_check';")" = "CHECK ((outcome = ANY (ARRAY['free'::text, 'paid'::text, 'uncharged'::text, 'failed'::text, 'refused'::text])))" ] \
  && pass "outcome CHECK adds 'refused'" || fail "outcome CHECK missing or different"
[ "$(psql_scalar fresh "SELECT indexdef FROM pg_indexes WHERE indexname='idx_collection_query_events_source';")" = "CREATE INDEX idx_collection_query_events_source ON public.collection_query_events USING btree (source, created_at)" ] \
  && pass "index (source, created_at)" || fail "index (source, created_at) missing or different"

# ---------------------------------------------------------------------------
# 4. Seeded upgrade, idempotency and the writers
# ---------------------------------------------------------------------------
U1='11111111-1111-1111-1111-111111111111'
CH1='c0000000-0000-0000-0000-0000000000c1'
new_db seeded
psql_file seeded "${BASE_INIT}"
psql_scalar seeded "INSERT INTO users (id, email, name, auth0_id) VALUES ('${U1}', 'talks@example.invalid', 'Talks', 'auth0|talks');" >/dev/null
psql_scalar seeded "INSERT INTO channels (id, name, user_id) VALUES ('${CH1}', 'Conference Talks 2026', '${U1}');" >/dev/null
psql_scalar seeded "INSERT INTO collection_query_events (collection_id, caller_kind, ip_hash, outcome) VALUES ('${CH1}', 'anon', 'h1', 'free'), ('${CH1}', 'key', NULL, 'paid'), ('${CH1}', 'payer', NULL, 'failed');" >/dev/null
if psql_file seeded "${MIG022}" 2>"${WORKDIR}/up1"; then pass "SEEDED: 022 applies over a table with events"
else fail "SEEDED: 022 failed :: $(head -c 300 "${WORKDIR}/up1")"; fi
[ "$(psql_scalar seeded "SELECT string_agg(DISTINCT source, ',') || '|' || count(*) FROM collection_query_events;")" = "v1|3" ] \
  && pass "SEEDED: every existing row is source 'v1'" || fail "SEEDED: existing rows are not all 'v1'"
psql_scalar seeded "COPY (SELECT id, xmin FROM collection_query_events ORDER BY id) TO STDOUT;" > "${WORKDIR}/xmin1"
if psql_file seeded "${MIG022}" 2>"${WORKDIR}/re1"; then pass "IDEMPOTENT: 022 re-applies without error"
else fail "IDEMPOTENT: re-applying 022 failed :: $(head -c 300 "${WORKDIR}/re1")"; fi
psql_scalar seeded "COPY (SELECT id, xmin FROM collection_query_events ORDER BY id) TO STDOUT;" > "${WORKDIR}/xmin2"
compare "IDEMPOTENT: re-applying 022 rewrites zero event rows (xmin unchanged)" "${WORKDIR}/xmin1" "${WORKDIR}/xmin2"
expect_ok seeded "WRITERS: a /v1 insert that names no source gets the default" \
  "INSERT INTO collection_query_events (collection_id, caller_kind, outcome) VALUES ('${CH1}', 'key', 'free');"
[ "$(psql_scalar seeded "SELECT count(*) FROM collection_query_events WHERE source='v1';")" = "4" ] \
  && pass "WRITERS: that row is source 'v1'" || fail "WRITERS: the default did not apply"
expect_ok seeded "WRITERS: a web free row inserts" \
  "INSERT INTO collection_query_events (collection_id, caller_kind, ip_hash, outcome, source) VALUES ('${CH1}', 'anon', 'h2', 'free', 'web');"
expect_ok seeded "WRITERS: a web refused row inserts" \
  "INSERT INTO collection_query_events (collection_id, caller_kind, ip_hash, outcome, source) VALUES ('${CH1}', 'anon', 'h2', 'refused', 'web');"
expect_error seeded "WRITERS: an unknown source is rejected" \
  "INSERT INTO collection_query_events (collection_id, caller_kind, outcome, source) VALUES ('${CH1}', 'anon', 'free', 'mobile');"
expect_error seeded "WRITERS: an unknown outcome is rejected" \
  "INSERT INTO collection_query_events (collection_id, caller_kind, outcome, source) VALUES ('${CH1}', 'anon', 'maybe', 'web');"
[ "$(psql_scalar seeded "SELECT string_agg(source || '/' || outcome || '=' || n, ',' ORDER BY source, outcome) FROM (SELECT source, outcome, count(*) n FROM collection_query_events GROUP BY 1, 2) t;")" = "v1/failed=1,v1/free=2,v1/paid=1,web/free=1,web/refused=1" ] \
  && pass "METRICS: GROUP BY source, outcome counts each kind" || fail "METRICS: unexpected grouping"

# ---------------------------------------------------------------------------
# 5. Rollback and re-apply
# ---------------------------------------------------------------------------
if psql_file seeded "${MIG022_DOWN}" 2>"${WORKDIR}/down0"; then fail "ROLLBACK: 022.down ran with web/refused rows present"
elif grep -q "refusing to roll back 022" "${WORKDIR}/down0"; then pass "ROLLBACK: 022.down refuses while web or refused rows exist"
else fail "ROLLBACK: 022.down failed for another reason :: $(head -c 300 "${WORKDIR}/down0")"; fi
[ "$(psql_scalar seeded "SELECT count(*) FROM collection_query_events;")" = "6" ] \
  && pass "ROLLBACK: the refusal changed nothing" || fail "ROLLBACK: rows changed despite the refusal"
psql_scalar seeded "DELETE FROM collection_query_events WHERE source='web';" >/dev/null
if psql_file seeded "${MIG022_DOWN}" 2>"${WORKDIR}/down1"; then pass "ROLLBACK: 022.down applies once only v1 rows remain"
else fail "ROLLBACK: 022.down failed :: $(head -c 300 "${WORKDIR}/down1")"; fi
dump_schema seeded "${WORKDIR}/schema.down"
compare "ROLLBACK: schema == the baseline" "${WORKDIR}/schema.base" "${WORKDIR}/schema.down"
[ "$(psql_scalar seeded "SELECT count(*) FROM collection_query_events;")" = "4" ] \
  && pass "ROLLBACK: the v1 rows are kept" || fail "ROLLBACK: v1 rows were lost"
if psql_file seeded "${MIG022}" 2>"${WORKDIR}/reup"; then pass "RE-APPLY: 022 applies again after rollback"
else fail "RE-APPLY: 022 failed after rollback :: $(head -c 300 "${WORKDIR}/reup")"; fi
dump_schema seeded "${WORKDIR}/schema.reup"
compare "RE-APPLY after rollback: schema == fresh init.sql again" "${WORKDIR}/schema.fresh" "${WORKDIR}/schema.reup"

# ---------------------------------------------------------------------------
# 6. Full replay (informational, #45): fresh init.sql + the runner replaying every migration
# ---------------------------------------------------------------------------
replay() {  # $1 db, $2 init.sql, $3 migrations dir; prints "ok" or "failed: <the violation>"
  new_db "$1"
  psql_file "$1" "$2"
  local dir="${WORKDIR}/replay-$1"
  mkdir -p "${dir}/migrations"
  cp "${RUNNER_JS}" "${dir}/migrate.js"
  cp "$3"/*.sql "${dir}/migrations/"
  if (cd "${dir}" && NODE_PATH="${REPO_ROOT}/node_modules" \
      DB_HOST=127.0.0.1 DB_PORT="${HOST_PORT}" DB_USERNAME=postgres DB_PASSWORD=test DB_NAME="$1" \
      node "${dir}/migrate.js" migrate) > "${WORKDIR}/replay-$1.log" 2>&1; then
    echo ok
  else
    echo "failed: $(grep -m1 -oE 'violates [a-z ]*constraint "[a-z_]+"' "${WORKDIR}/replay-$1.log" || echo 'error (see the runner log)')"
  fi
}
mkdir -p "${WORKDIR}/base-tree"
git -C "${REPO_ROOT}" archive "${BASE_REF}" database/migrations | tar -x -C "${WORKDIR}/base-tree"
BASE_REPLAY="$(replay replaybase "${BASE_INIT}" "${WORKDIR}/base-tree/database/migrations")"
TREE_REPLAY="$(replay replaytree "${INIT_CURRENT}" "${REPO_ROOT}/database/migrations")"
echo "INFO  full replay, baseline: ${BASE_REPLAY}"
echo "INFO  full replay, this tree: ${TREE_REPLAY}"
if [ "${BASE_REPLAY}" = "${TREE_REPLAY}" ]; then
  pass "FULL REPLAY (#45): 022 does not change the outcome (baseline and tree: ${TREE_REPLAY})"
else
  fail "FULL REPLAY (#45): 022 changed the outcome (baseline: ${BASE_REPLAY}; tree: ${TREE_REPLAY})"
fi

echo
if [ "${FAILURES}" -eq 0 ]; then
  echo "=== ALL CHECKS PASSED — 022 validated: fresh, baseline+psql, baseline+compiled runner, pg_dump, shape, seeded, writers, rollback (refusing and clean), full-replay parity ==="
  exit 0
fi
echo "=== ${FAILURES} CHECK(S) FAILED ==="
exit 1
