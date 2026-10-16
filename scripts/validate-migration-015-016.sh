#!/usr/bin/env bash
#
# validate-migration-015-016.sh — Docker validation for migrations 015 + 016 (T1-P1).
#
# ##############################################################################
# # THIS SCRIPT NEVER TOUCHES A REAL DATABASE.                                 #
# #                                                                            #
# # It only ever talks to a DISPOSABLE postgres:15 container named             #
# # `migtest015`, which it creates and destroys itself. It reads no DB env      #
# # vars from the caller, opens no connection to the cluster, and runs no       #
# # kubectl. Migrations 015/016 are applied to production ONLY by the           #
# # api-service init container, at the operator's deploy gate. Do not add a    #
# # "convenience" flag to point this at a real DB.                              #
# ##############################################################################
#
# What it proves:
#   0. The baseline init.sql is genuinely the previous release (has knowledge_contexts,
#      lacks ingest_jobs) and Postgres auto-named the two inline CHECKs the migrations
#      drop: token_transactions_transaction_type_check, knowledge_contexts_origin_check.
#   1. Schema convergence (columns, constraints, indexes of channels, videos,
#      ingest_jobs, token_transactions, knowledge_contexts) across:
#        A  fresh working-tree init.sql
#        B  main init.sql + 015 + 016 (psql)
#        R  main init.sql + the COMPILED runner (dist/database/migrate.js) — the
#           init-container path. A second runner pass is a no-op.
#      and the harness can tell schemas apart (A differs from the bare baseline).
#   2. CHECK behaviour: 'ingest' accepted / 'bogus' rejected; kind and origin accept
#      'collection'; kind defaults to 'channel' on pre-existing rows.
#   3. Idempotency: re-applying 015 + 016 to a seeded database errors on nothing and
#      physically rewrites ZERO rows (xmin witnesses).
#   4. Rollback: 016.down then 015.down restores the main schema exactly; re-applying
#      afterwards converges on A again. 016.down refuses while an 'ingest' row exists.
#
# Usage:
#   npm run build                                  # emits dist/database/migrate.js
#   bash scripts/validate-migration-015-016.sh

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MIG015="${REPO_ROOT}/database/migrations/015_collections_ingest_jobs.sql"
MIG015_DOWN="${REPO_ROOT}/database/migrations/015_collections_ingest_jobs.down.sql"
MIG016="${REPO_ROOT}/database/migrations/016_token_transactions_ingest.sql"
MIG016_DOWN="${REPO_ROOT}/database/migrations/016_token_transactions_ingest.down.sql"
INIT_CURRENT="${REPO_ROOT}/database/init.sql"
RUNNER_JS="${REPO_ROOT}/dist/database/migrate.js"

CONTAINER="migtest015"
WORKDIR="$(mktemp -d)"
FAILURES=0

U1='11111111-1111-1111-1111-111111111111'
CH1='c0000000-0000-0000-0000-0000000000c1'
V1='a0000000-0000-0000-0000-0000000000a1'
T1='e0000000-0000-0000-0000-0000000000e1'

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

# Columns, constraints and indexes of every table 015/016 touch, as sorted text.
dump_schema() {
  local db="$1" out="$2"
  psql_scalar "${db}" "COPY (
    SELECT 'col|' || table_name || '|' || column_name || '|' || data_type || '|'
           || COALESCE(character_maximum_length::text,'-') || '|' || is_nullable
           || '|' || COALESCE(column_default,'-')
    FROM information_schema.columns
    WHERE table_schema='public'
      AND table_name IN ('channels','videos','ingest_jobs','token_transactions','knowledge_contexts')
    UNION ALL
    SELECT 'con|' || rel.relname || '|' || con.conname || '|' || pg_get_constraintdef(con.oid)
    FROM pg_constraint con JOIN pg_class rel ON rel.oid = con.conrelid
    WHERE rel.relname IN ('channels','videos','ingest_jobs','token_transactions','knowledge_contexts')
    UNION ALL
    SELECT 'idx|' || tablename || '|' || indexname || '|' || indexdef
    FROM pg_indexes
    WHERE schemaname='public'
      AND tablename IN ('channels','videos','ingest_jobs','token_transactions','knowledge_contexts')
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
for f in "${MIG015}" "${MIG015_DOWN}" "${MIG016}" "${MIG016_DOWN}" "${INIT_CURRENT}"; do
  [ -f "${f}" ] || die "missing ${f}"
done
command -v docker >/dev/null 2>&1 || die "docker is required"
docker ps >/dev/null 2>&1 || die "docker daemon is not running (open -a Docker)"
[ -f "${RUNNER_JS}" ] || die "missing ${RUNNER_JS} — run 'npm run build' first"

BASE_INIT="${WORKDIR}/init.main.sql"
git -C "${REPO_ROOT}" show main:database/init.sql > "${BASE_INIT}" 2>/dev/null \
  || die "cannot read main:database/init.sql — order B would be meaningless. Refusing to run."
grep -qi "CREATE TABLE IF NOT EXISTS knowledge_contexts" "${BASE_INIT}" \
  || die "baseline is the WRONG ERA — it has no knowledge_contexts (pre-014). Refusing to run."
if grep -qi "ingest_jobs" "${BASE_INIT}"; then
  die "baseline is CONTAMINATED — main:init.sql already contains ingest_jobs, so order B would be a \
second copy of order A (a FALSE PASS). Refusing to run."
fi
pass "baseline main:database/init.sql is the previous release (HAS knowledge_contexts, NO ingest_jobs)"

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
# pg_isready can answer during the entrypoint's temporary init server; wait for a real query.
for _ in $(seq 1 30); do
  psql_scalar postgres "SELECT 1" >/dev/null 2>&1 && break
  sleep 1
done
HOST_PORT="$(docker port "${CONTAINER}" 5432/tcp | head -1 | sed 's/.*://')"
[ -n "${HOST_PORT}" ] || die "could not resolve the container's published port"

# ---------------------------------------------------------------------------
# 2. Baseline: confirm the auto-generated CHECK names the migrations rely on
# ---------------------------------------------------------------------------
new_db base
psql_file base "${BASE_INIT}"
dump_schema base "${WORKDIR}/schema.base"
for c in token_transactions_transaction_type_check knowledge_contexts_origin_check; do
  n=$(psql_scalar base "SELECT count(*) FROM pg_constraint WHERE conname='${c}';")
  [ "${n}" = "1" ] && pass "baseline: Postgres auto-named the inline CHECK '${c}'" \
                   || fail "baseline: constraint '${c}' NOT FOUND — the migration's DROP IF EXISTS would silently miss it"
done

# ---------------------------------------------------------------------------
# 3. Convergence: A (fresh) == B (main + 015 + 016) == R (main + compiled runner)
# ---------------------------------------------------------------------------
new_db fresh
psql_file fresh "${INIT_CURRENT}"
dump_schema fresh "${WORKDIR}/schema.fresh"
pass "ORDER A (fresh init.sql): loaded"

new_db upgraded
psql_file upgraded "${BASE_INIT}"
psql_file upgraded "${MIG015}"
psql_file upgraded "${MIG016}"
dump_schema upgraded "${WORKDIR}/schema.upgraded"
pass "ORDER B (main init.sql + 015 + 016): applied"

# The compiled runner resolves its .sql files from <its dir>/migrations, exactly as in the
# image (the Dockerfile copies them to dist/database/migrations). Stage that layout here.
RUNNER_DIR="${WORKDIR}/runner"
mkdir -p "${RUNNER_DIR}/migrations"
cp "${RUNNER_JS}" "${RUNNER_DIR}/migrate.js"
cp "${REPO_ROOT}"/database/migrations/*.sql "${RUNNER_DIR}/migrations/"
run_runner() {
  NODE_PATH="${REPO_ROOT}/node_modules" \
  DB_HOST=127.0.0.1 DB_PORT="${HOST_PORT}" DB_USERNAME=postgres DB_PASSWORD=test DB_NAME="$1" \
    node "${RUNNER_DIR}/migrate.js" migrate
}
new_db runner
psql_file runner "${BASE_INIT}"
if run_runner runner > "${WORKDIR}/runner1.log" 2>&1; then
  pass "ORDER R (main init.sql + compiled runner): every pending migration applied"
else
  fail "ORDER R: compiled runner FAILED"; tail -20 "${WORKDIR}/runner1.log"
fi
grep -q "015" "${WORKDIR}/runner1.log" && grep -q "016" "${WORKDIR}/runner1.log" \
  && pass "ORDER R: runner log lists 015 and 016 as applied" \
  || fail "ORDER R: runner log does not mention 015/016"
dump_schema runner "${WORKDIR}/schema.runner"
psql_scalar runner "COPY (SELECT version, name, applied_at FROM schema_migrations ORDER BY version) TO STDOUT;" > "${WORKDIR}/sm1"
if run_runner runner > "${WORKDIR}/runner2.log" 2>&1 && grep -q "up to date" "${WORKDIR}/runner2.log"; then
  pass "ORDER R: second runner pass reports 'up to date'"
else
  fail "ORDER R: second runner pass did not report up to date"; tail -20 "${WORKDIR}/runner2.log"
fi
psql_scalar runner "COPY (SELECT version, name, applied_at FROM schema_migrations ORDER BY version) TO STDOUT;" > "${WORKDIR}/sm2"
compare "ORDER R: schema_migrations unchanged by the second pass" "${WORKDIR}/sm1" "${WORKDIR}/sm2"

compare "CONVERGENCE A==B: fresh init.sql and (main init.sql + 015 + 016) are schema-identical" \
  "${WORKDIR}/schema.fresh" "${WORKDIR}/schema.upgraded"
compare "CONVERGENCE A==R: fresh init.sql and (main init.sql + compiled runner) are schema-identical" \
  "${WORKDIR}/schema.fresh" "${WORKDIR}/schema.runner"
if diff -q "${WORKDIR}/schema.base" "${WORKDIR}/schema.fresh" >/dev/null; then
  fail "HARNESS: fresh schema is identical to the bare baseline — the dump cannot see 015/016"
else
  pass "HARNESS: the dump distinguishes the baseline from A ($(diff "${WORKDIR}/schema.base" "${WORKDIR}/schema.fresh" | grep -c '^>') new lines)"
fi

n=$(psql_scalar fresh "SELECT count(*) FROM pg_constraint con JOIN pg_class rel ON rel.oid=con.conrelid
    WHERE rel.relname='token_transactions' AND con.contype='c'
      AND pg_get_constraintdef(con.oid) ILIKE '%transaction_type%';")
[ "${n}" = "1" ] && pass "exactly ONE transaction_type CHECK on token_transactions (no stale duplicate)" \
                 || fail "expected 1 transaction_type CHECK, found ${n}"

# ---------------------------------------------------------------------------
# 4. Seeded upgrade: pre-existing rows, idempotent re-apply, CHECK behaviour
# ---------------------------------------------------------------------------
new_db seeded
psql_file seeded "${BASE_INIT}"
psql_db seeded >/dev/null <<SQL
INSERT INTO users (id, email, name, auth0_id) VALUES ('${U1}', 'u1@example.com', 'User One', 'auth0|u1');
INSERT INTO channels (id, name, user_id) VALUES ('${CH1}', 'CH1', '${U1}');
INSERT INTO videos (id, youtube_id, title, channel_id) VALUES ('${V1}', 'dQw4w9WgXcQ', 'V1', '${CH1}');
INSERT INTO token_transactions (id, user_id, transaction_type, tokens) VALUES ('${T1}', '${U1}', 'purchase', 1000);
SQL
counts=$(psql_scalar seeded "SELECT (SELECT count(*) FROM channels)||'/'||(SELECT count(*) FROM videos)||'/'||(SELECT count(*) FROM token_transactions);")
[ "${counts}" = "1/1/1" ] && pass "SEED SANITY: 1 channel / 1 video / 1 token_transaction" \
                         || die "SEED SANITY: expected 1/1/1, got ${counts} — assertions below would be vacuous"

psql_file seeded "${MIG015}"
psql_file seeded "${MIG016}"
pass "seeded: 015 + 016 applied over existing rows"

[ "$(psql_scalar seeded "SELECT kind FROM channels WHERE id='${CH1}';")" = "channel" ] \
  && pass "pre-existing channel reads kind='channel' (column default)" \
  || fail "pre-existing channel kind is not 'channel'"

psql_db seeded >/dev/null <<'SQL'
CREATE TABLE _w_channels AS SELECT id, xmin::text AS x FROM channels;
CREATE TABLE _w_videos   AS SELECT id, xmin::text AS x FROM videos;
CREATE TABLE _w_tt       AS SELECT id, xmin::text AS x FROM token_transactions;
SQL
if psql_file seeded "${MIG015}" 2>"${WORKDIR}/re1" && psql_file seeded "${MIG016}" 2>"${WORKDIR}/re2"; then
  pass "IDEMPOTENCY: 015 + 016 re-applied without error"
else
  fail "IDEMPOTENCY: re-apply ERRORED :: $(cat "${WORKDIR}/re1" "${WORKDIR}/re2" | grep -m1 ERROR || true)"
fi
rewritten=$(psql_scalar seeded "SELECT
    (SELECT count(*) FROM channels c JOIN _w_channels w ON w.id=c.id WHERE c.xmin::text<>w.x) +
    (SELECT count(*) FROM videos v JOIN _w_videos w ON w.id=v.id WHERE v.xmin::text<>w.x) +
    (SELECT count(*) FROM token_transactions t JOIN _w_tt w ON w.id=t.id WHERE t.xmin::text<>w.x);")
[ "${rewritten}" = "0" ] && pass "IDEMPOTENCY: re-apply physically rewrote ZERO rows (xmin witnesses)" \
                         || fail "IDEMPOTENCY: re-apply rewrote ${rewritten} row(s)"
psql_scalar seeded "DROP TABLE _w_channels, _w_videos, _w_tt;" >/dev/null
dump_schema seeded "${WORKDIR}/schema.seeded"
compare "CONVERGENCE A==seeded: after re-apply the seeded DB still matches fresh init.sql" \
  "${WORKDIR}/schema.fresh" "${WORKDIR}/schema.seeded"

expect_ok    seeded "CHECK: token_transactions accepts transaction_type='ingest'" \
  "INSERT INTO token_transactions (user_id, transaction_type, tokens) VALUES ('${U1}', 'ingest', -10);"
expect_error seeded "CHECK: token_transactions rejects transaction_type='bogus'" \
  "INSERT INTO token_transactions (user_id, transaction_type, tokens) VALUES ('${U1}', 'bogus', 1);"
expect_ok    seeded "CHECK: channels accepts kind='collection'" \
  "INSERT INTO channels (name, user_id, kind) VALUES ('Coll', '${U1}', 'collection');"
expect_error seeded "CHECK: channels rejects kind='bogus'" \
  "INSERT INTO channels (name, user_id, kind) VALUES ('Bad', '${U1}', 'bogus');"
expect_ok    seeded "CHECK: knowledge_contexts accepts origin='collection'" \
  "INSERT INTO knowledge_contexts (user_id, context_id, origin) VALUES ('${U1}', 'coll-1', 'collection');"
expect_error seeded "CHECK: knowledge_contexts rejects origin='bogus'" \
  "INSERT INTO knowledge_contexts (user_id, context_id, origin) VALUES ('${U1}', 'bad-1', 'bogus');"
expect_ok    seeded "ingest_jobs + FK: a job row is created and videos.ingest_job_id links to it" \
  "WITH j AS (INSERT INTO ingest_jobs (user_id, channel_id, status) VALUES ('${U1}', '${CH1}', 'queued') RETURNING id)
   UPDATE videos SET ingest_job_id = (SELECT id FROM j), transcript_source = 'captions' WHERE id = '${V1}';"
expect_error seeded "CHECK: ingest_jobs rejects status='bogus'" \
  "INSERT INTO ingest_jobs (user_id, channel_id, status) VALUES ('${U1}', '${CH1}', 'bogus');"
expect_error seeded "UNIQUE: ingest_jobs rejects a duplicate (user_id, idempotency_key)" \
  "INSERT INTO ingest_jobs (user_id, channel_id, status, idempotency_key) VALUES
     ('${U1}', '${CH1}', 'queued', 'k1'), ('${U1}', '${CH1}', 'queued', 'k1');"
expect_error seeded "ROLLBACK GUARD: 016.down refuses while an 'ingest' row exists (no silent money rewrite)" \
  "$(cat "${MIG016_DOWN}")"

# ---------------------------------------------------------------------------
# 5. Rollback restores main's schema; re-apply converges on A again
# ---------------------------------------------------------------------------
if psql_file upgraded "${MIG016_DOWN}" 2>"${WORKDIR}/dn1" && psql_file upgraded "${MIG015_DOWN}" 2>"${WORKDIR}/dn2"; then
  pass "ROLLBACK: 016.down then 015.down applied without error"
else
  fail "ROLLBACK ERRORED :: $(cat "${WORKDIR}/dn1" "${WORKDIR}/dn2" | grep -m1 ERROR || true)"
fi
dump_schema upgraded "${WORKDIR}/schema.down"
compare "ROLLBACK: schema after down migrations == main init.sql schema" \
  "${WORKDIR}/schema.base" "${WORKDIR}/schema.down"
psql_file upgraded "${MIG015}"
psql_file upgraded "${MIG016}"
dump_schema upgraded "${WORKDIR}/schema.reup"
compare "RE-APPLY after rollback: schema == fresh init.sql again" \
  "${WORKDIR}/schema.fresh" "${WORKDIR}/schema.reup"

echo
if [ "${FAILURES}" -eq 0 ]; then
  echo "=== ALL CHECKS PASSED — 015 + 016 validated: fresh, main+psql, main+compiled runner, rollback ==="
  exit 0
fi
echo "=== ${FAILURES} CHECK(S) FAILED ==="
exit 1
