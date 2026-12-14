#!/usr/bin/env bash
#
# validate-migration-023.sh — Docker validation for migration 023 (EVAL_FIX_1: per-dimension
# results, faithfulness and trials). Adapted from validate-migration-021.sh.
#
# ##############################################################################
# # THIS SCRIPT NEVER TOUCHES A REAL DATABASE.                                 #
# #                                                                            #
# # It only ever talks to a DISPOSABLE postgres:15 container named             #
# # `migtest023`, which it creates and destroys itself. It reads no DB env      #
# # vars from the caller, opens no connection to the cluster, and runs no       #
# # kubectl. Migration 023 is applied to production ONLY by the api-service     #
# # init container, at the operator's deploy gate.                              #
# ##############################################################################
#
# What it proves (EVAL_FIX_1.md R9):
#   0. The baseline init.sql (BASE_REF, default origin/main) is the previous release:
#      it has 022 and lacks 023's columns.
#   1. Convergence: A fresh working-tree init.sql == B baseline init.sql + 023 (psql) ==
#      R baseline init.sql + 001–022 recorded + the COMPILED runner; a second runner pass is
#      a no-op. Also a pg_dump --schema-only of A and B (comments included), normalised.
#   2. Shape: the four columns, their types, defaults and NOT NULLs, both CHECKs, and the
#      scoring_strategy comment naming faithfulness.
#   3. Seeded upgrade: rows written before 023 take the defaults (trial 1, trials 1,
#      min_pass_rate 1.00, sources []); the CHECKs reject trials 0/6 and min_pass_rate
#      outside 0..1.
#   4. Idempotency: 023 re-applied to a seeded database errors on nothing and rewrites
#      ZERO rows (xmin witnesses).
#   5. Rollback: 023.down drops the columns and CHECKs and restores the two old comments
#      (pg_dump == baseline); 023 re-applies and converges on A again.
#
# Usage:
#   npm run build                                  # emits dist/database/migrate.js
#   bash scripts/validate-migration-023.sh

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MIG023="${REPO_ROOT}/database/migrations/023_eval_fix_1.sql"
MIG023_DOWN="${REPO_ROOT}/database/migrations/023_eval_fix_1.down.sql"
INIT_CURRENT="${REPO_ROOT}/database/init.sql"
RUNNER_JS="${REPO_ROOT}/dist/database/migrate.js"
BASE_REF="${BASE_REF:-origin/main}"

CONTAINER="migtest023"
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

TABLES="'eval_suites','eval_runs','eval_run_results','eval_scenarios'"

# Columns, constraints and indexes of every table 023 touches, as sorted text.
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
for f in "${MIG023}" "${MIG023_DOWN}" "${INIT_CURRENT}"; do
  [ -f "${f}" ] || die "missing ${f}"
done
command -v docker >/dev/null 2>&1 || die "docker is required"
docker ps >/dev/null 2>&1 || die "docker daemon is not running (open -a Docker)"
[ -f "${RUNNER_JS}" ] || die "missing ${RUNNER_JS} — run 'npm run build' first"

BASE_INIT="${WORKDIR}/init.base.sql"
git -C "${REPO_ROOT}" show "${BASE_REF}:database/init.sql" > "${BASE_INIT}" 2>/dev/null \
  || die "cannot read ${BASE_REF}:database/init.sql — order B would be meaningless. Refusing to run."
grep -q "collection_query_events_source_check" "${BASE_INIT}" \
  || die "baseline is the WRONG ERA — it lacks 022 (collection_query_events_source_check). Refusing to run."
if grep -qi "min_pass_rate\|eval_runs_trials_check" "${BASE_INIT}"; then
  die "baseline is CONTAMINATED — ${BASE_REF}:init.sql already has 023's columns (a FALSE PASS). Refusing to run."
fi
pass "baseline ${BASE_REF}:database/init.sql is the previous release (HAS 022, NO 023 columns)"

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
# 2. Convergence: A (fresh) == B (baseline + 023) == R (baseline + compiled runner)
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
psql_file upgraded "${MIG023}"
dump_schema upgraded "${WORKDIR}/schema.upgraded"
pass "ORDER B (baseline init.sql + 023): applied"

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
# The production path: the live database has 001–022 recorded in schema_migrations, so the init
# container's runner applies only 023. Record them the same way here. (Replaying EVERY migration
# over a fresh init.sql fails since 020, independent of 023; see validate-migration-021.sh.)
psql_scalar runner "CREATE TABLE IF NOT EXISTS schema_migrations (version VARCHAR(20) PRIMARY KEY, name VARCHAR(255) NOT NULL, applied_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP);" >/dev/null
for f in "${REPO_ROOT}"/database/migrations/[0-9][0-9][0-9]_*.sql; do
  base="$(basename "${f}" .sql)"
  case "${base}" in *.down) continue ;; esac
  version="${base%%_*}"
  [ "${version}" \< "023" ] || continue
  psql_scalar runner "INSERT INTO schema_migrations (version, name) VALUES ('${version}', '${base#*_}') ON CONFLICT DO NOTHING;" >/dev/null
done
[ "$(psql_scalar runner "SELECT count(*) FROM schema_migrations WHERE version < '023';")" -ge 22 ] \
  && pass "ORDER R: 001–022 recorded as applied (the production database's state)" \
  || fail "ORDER R: could not record 001–022"
if run_runner runner > "${WORKDIR}/runner1.log" 2>&1; then
  pass "ORDER R (baseline init.sql + 001–022 recorded + compiled runner): the pending migration applied"
else
  fail "ORDER R: compiled runner FAILED"; tail -40 "${WORKDIR}/runner1.log"
fi
[ "$(psql_scalar runner "SELECT string_agg(version, ',' ORDER BY version) FROM schema_migrations WHERE version >= '023';")" = "023" ] \
  && pass "ORDER R: the runner applied exactly 023" \
  || fail "ORDER R: the runner applied something other than exactly 023" 
grep -q "023" "${WORKDIR}/runner1.log" \
  && pass "ORDER R: runner log lists 023 as applied" \
  || fail "ORDER R: runner log does not mention 023"
[ "$(psql_scalar runner "SELECT count(*) FROM schema_migrations WHERE version='023';")" = "1" ] \
  && pass "ORDER R: schema_migrations records 023" \
  || fail "ORDER R: schema_migrations has no 023 row"
dump_schema runner "${WORKDIR}/schema.runner"
psql_scalar runner "COPY (SELECT version, name, applied_at FROM schema_migrations ORDER BY version) TO STDOUT;" > "${WORKDIR}/sm1"
if run_runner runner > "${WORKDIR}/runner2.log" 2>&1 && grep -q "up to date" "${WORKDIR}/runner2.log"; then
  pass "ORDER R: second runner pass reports 'up to date'"
else
  fail "ORDER R: second runner pass did not report up to date"; tail -20 "${WORKDIR}/runner2.log"
fi
psql_scalar runner "COPY (SELECT version, name, applied_at FROM schema_migrations ORDER BY version) TO STDOUT;" > "${WORKDIR}/sm2"
compare "ORDER R: schema_migrations unchanged by the second pass" "${WORKDIR}/sm1" "${WORKDIR}/sm2"

compare "CONVERGENCE A==B: fresh init.sql and (baseline init.sql + 023) are schema-identical" \
  "${WORKDIR}/schema.fresh" "${WORKDIR}/schema.upgraded"
compare "CONVERGENCE A==R: fresh init.sql and (baseline init.sql + compiled runner) are schema-identical" \
  "${WORKDIR}/schema.fresh" "${WORKDIR}/schema.runner"
if diff -q "${WORKDIR}/schema.base" "${WORKDIR}/schema.fresh" >/dev/null; then
  fail "HARNESS: fresh schema is identical to the bare baseline — the dump cannot see 023"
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
compare "PG_DUMP A==B: pg_dump --schema-only of fresh and (baseline + 023) is identical" \
  "${WORKDIR}/dump.fresh" "${WORKDIR}/dump.upgraded"

# ---------------------------------------------------------------------------
# 3. Shape
# ---------------------------------------------------------------------------
col() { psql_scalar fresh "SELECT data_type || '|' || COALESCE(numeric_precision::text,'-') || ',' || COALESCE(numeric_scale::text,'-') || '|' || is_nullable || '|' || COALESCE(column_default,'-') FROM information_schema.columns WHERE table_name='$1' AND column_name='$2';"; }
expect_col() {
  local got; got="$(col "$1" "$2")"
  [ "${got}" = "$3" ] && pass "$1.$2: ${got}" || fail "$1.$2: expected '$3', got '${got}'"
}
condef() { psql_scalar fresh "SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname='$1';"; }
expect_col eval_run_results sources       "jsonb|-,-|YES|'[]'::jsonb"
expect_col eval_run_results trial         "smallint|16,0|NO|1"
expect_col eval_runs        trials        "smallint|16,0|NO|1"
expect_col eval_suites      min_pass_rate "numeric|3,2|NO|1.00"
[ "$(condef eval_runs_trials_check)" = "CHECK (((trials >= 1) AND (trials <= 5)))" ] \
  && pass "eval_runs_trials_check: trials 1..5" || fail "eval_runs_trials_check missing or different: $(condef eval_runs_trials_check)"
[ "$(condef eval_suites_min_pass_rate_check)" = "CHECK (((min_pass_rate >= (0)::numeric) AND (min_pass_rate <= (1)::numeric)))" ] \
  && pass "eval_suites_min_pass_rate_check: 0..1" || fail "eval_suites_min_pass_rate_check missing or different: $(condef eval_suites_min_pass_rate_check)"
psql_scalar fresh "SELECT col_description('eval_scenarios'::regclass, (SELECT attnum FROM pg_attribute WHERE attrelid='eval_scenarios'::regclass AND attname='scoring_strategy'));" | grep -q "faithfulness" \
  && pass "eval_scenarios.scoring_strategy comment names faithfulness" || fail "eval_scenarios.scoring_strategy comment does not name faithfulness"

# ---------------------------------------------------------------------------
# 4. Seeded upgrade, CHECKs and idempotency
# ---------------------------------------------------------------------------
U1='11111111-1111-1111-1111-111111111111'
CH1='c0000000-0000-0000-0000-0000000000c1'
W1='b0000000-0000-0000-0000-0000000000b1'
S1='d0000000-0000-0000-0000-0000000000d1'
R1='e0000000-0000-0000-0000-0000000000e1'
new_db seeded
psql_file seeded "${BASE_INIT}"
psql_scalar seeded "INSERT INTO users (id, email, name, auth0_id) VALUES ('${U1}', 'evals@example.invalid', 'Evals', 'auth0|evals');" >/dev/null
psql_scalar seeded "INSERT INTO channels (id, name, user_id) VALUES ('${CH1}', 'Eval channel', '${U1}');" >/dev/null
psql_scalar seeded "INSERT INTO widgets (id, name, channel_id) VALUES ('${W1}', 'Eval widget', '${CH1}');" >/dev/null
psql_scalar seeded "INSERT INTO eval_suites (id, widget_id, name) VALUES ('${S1}', '${W1}', 'Suite');" >/dev/null
psql_scalar seeded "INSERT INTO eval_runs (id, widget_id, user_id, status, suite_ids, total_scenarios) VALUES ('${R1}', '${W1}', '${U1}', 'completed', '[\"${S1}\"]', 2);" >/dev/null
psql_scalar seeded "INSERT INTO eval_run_results (run_id, scenario_id, suite_id, question, status, passed, score) VALUES ('${R1}', 'sc-1', '${S1}', 'Question one?', 'completed', true, 0.9), ('${R1}', 'sc-2', '${S1}', 'Question two?', 'completed', false, 0.4);" >/dev/null
if psql_file seeded "${MIG023}" 2>"${WORKDIR}/up1"; then pass "SEEDED: 023 applies over a database with suites, runs and results"
else fail "SEEDED: 023 failed :: $(head -c 300 "${WORKDIR}/up1")"; fi
[ "$(psql_scalar seeded "SELECT string_agg(trial::text || '/' || sources::text, ',' ORDER BY scenario_id) FROM eval_run_results;")" = "1/[],1/[]" ] \
  && pass "SEEDED: existing results take trial 1 and sources []" || fail "SEEDED: existing results did not take the defaults"
[ "$(psql_scalar seeded "SELECT trials FROM eval_runs WHERE id='${R1}';")" = "1" ] \
  && pass "SEEDED: the existing run takes trials 1" || fail "SEEDED: the existing run did not take trials 1"
[ "$(psql_scalar seeded "SELECT min_pass_rate FROM eval_suites WHERE id='${S1}';")" = "1.00" ] \
  && pass "SEEDED: the existing suite takes min_pass_rate 1.00" || fail "SEEDED: the existing suite did not take 1.00"
expect_ok    seeded "CHECK: trials 5 is accepted"            "UPDATE eval_runs SET trials=5 WHERE id='${R1}';"
expect_error seeded "CHECK: trials 0 is rejected"            "UPDATE eval_runs SET trials=0 WHERE id='${R1}';"
expect_error seeded "CHECK: trials 6 is rejected"            "UPDATE eval_runs SET trials=6 WHERE id='${R1}';"
expect_ok    seeded "CHECK: min_pass_rate 0.67 is accepted"  "UPDATE eval_suites SET min_pass_rate=0.67 WHERE id='${S1}';"
expect_error seeded "CHECK: min_pass_rate 1.01 is rejected"  "UPDATE eval_suites SET min_pass_rate=1.01 WHERE id='${S1}';"
expect_error seeded "CHECK: min_pass_rate -0.01 is rejected" "UPDATE eval_suites SET min_pass_rate=-0.01 WHERE id='${S1}';"
expect_ok    seeded "SEEDED: a trial-2 row with sources inserts" \
  "INSERT INTO eval_run_results (run_id, scenario_id, suite_id, question, status, trial, sources) VALUES ('${R1}', 'sc-1', '${S1}', 'Question one?', 'completed', 2, '[{\"documentId\":\"content_a_001\",\"title\":\"Talk A\",\"relevanceScore\":0.9,\"snippet\":\"text\"}]');"
XMIN_SQL="COPY (SELECT 'r', id::text, xmin::text FROM eval_run_results UNION ALL SELECT 'run', id::text, xmin::text FROM eval_runs UNION ALL SELECT 's', id::text, xmin::text FROM eval_suites ORDER BY 1, 2) TO STDOUT;"
psql_scalar seeded "${XMIN_SQL}" > "${WORKDIR}/xmin1"
if psql_file seeded "${MIG023}" 2>"${WORKDIR}/re1"; then pass "IDEMPOTENT: 023 re-applies without error"
else fail "IDEMPOTENT: re-applying 023 failed :: $(head -c 300 "${WORKDIR}/re1")"; fi
psql_scalar seeded "${XMIN_SQL}" > "${WORKDIR}/xmin2"
compare "IDEMPOTENT: re-applying 023 rewrites zero rows (xmin unchanged)" "${WORKDIR}/xmin1" "${WORKDIR}/xmin2"

# ---------------------------------------------------------------------------
# 5. Rollback and re-apply
# ---------------------------------------------------------------------------
if psql_file seeded "${MIG023_DOWN}" 2>"${WORKDIR}/down1"; then pass "ROLLBACK: 023.down applies"
else fail "ROLLBACK: 023.down failed :: $(head -c 300 "${WORKDIR}/down1")"; fi
dump_schema seeded "${WORKDIR}/schema.down"
compare "ROLLBACK: schema == the baseline (no 023 columns or CHECKs left)" "${WORKDIR}/schema.base" "${WORKDIR}/schema.down"
pgdump base > "${WORKDIR}/dump.base"
pgdump seeded > "${WORKDIR}/dump.down"
compare "ROLLBACK: pg_dump --schema-only (comments included) == the baseline" "${WORKDIR}/dump.base" "${WORKDIR}/dump.down"
if psql_file seeded "${MIG023}" 2>"${WORKDIR}/reup"; then pass "RE-APPLY: 023 applies again after rollback"
else fail "RE-APPLY: 023 failed after rollback :: $(head -c 300 "${WORKDIR}/reup")"; fi
dump_schema seeded "${WORKDIR}/schema.reup"
compare "RE-APPLY after rollback: schema == fresh init.sql again" "${WORKDIR}/schema.fresh" "${WORKDIR}/schema.reup"

echo
if [ "${FAILURES}" -eq 0 ]; then
  echo "=== ALL CHECKS PASSED — 023 validated: fresh, baseline+psql, baseline+compiled runner, pg_dump, shape, seeded, CHECKs, idempotency, rollback ==="
  exit 0
fi
echo "=== ${FAILURES} CHECK(S) FAILED ==="
exit 1
