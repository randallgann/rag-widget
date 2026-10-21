#!/usr/bin/env bash
#
# validate-migration-019.sh — Docker validation for migration 019 (TC1, public collections +
# collection_query_events).
#
# ##############################################################################
# # THIS SCRIPT NEVER TOUCHES A REAL DATABASE.                                 #
# #                                                                            #
# # It only ever talks to a DISPOSABLE postgres:15 container named             #
# # `migtest019`, which it creates and destroys itself. It reads no DB env      #
# # vars from the caller, opens no connection to the cluster, and runs no       #
# # kubectl. Migration 019 is applied to production ONLY by the api-service     #
# # init container, at the operator's deploy gate.                              #
# ##############################################################################
#
# What it proves (TALKS_COLLECTION_PLAN.md §8.6):
#   0. The baseline init.sql (BASE_REF, default origin/main) is the previous release:
#      it has x402_payments (018) and lacks collection_query_events.
#   1. Convergence: A fresh working-tree init.sql == B baseline init.sql + 019 (psql) ==
#      R baseline init.sql + the COMPILED runner (dist/database/migrate.js); a second
#      runner pass is a no-op. Also a pg_dump --schema-only of A and B, normalised.
#   2. Shape: visibility defaults to 'private' and its CHECK; the events table's CHECKs,
#      FKs (CASCADE / SET NULL) and three indexes; the id default matches ingest_jobs.
#   3. Idempotency: 019 re-applied to a seeded database errors on nothing and rewrites
#      ZERO rows (xmin witnesses).
#   4. Rollback: 019.down REFUSES while collection_query_events has rows (and changes
#      nothing); without rows it restores the baseline schema exactly; 019 re-applies and
#      converges on A again.
#
# Usage:
#   npm run build                                  # emits dist/database/migrate.js
#   bash scripts/validate-migration-019.sh

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MIG019="${REPO_ROOT}/database/migrations/019_public_collections.sql"
MIG019_DOWN="${REPO_ROOT}/database/migrations/019_public_collections.down.sql"
INIT_CURRENT="${REPO_ROOT}/database/init.sql"
RUNNER_JS="${REPO_ROOT}/dist/database/migrate.js"
BASE_REF="${BASE_REF:-origin/main}"

CONTAINER="migtest019"
WORKDIR="$(mktemp -d)"
FAILURES=0

U1='11111111-1111-1111-1111-111111111111'
U2='22222222-2222-2222-2222-222222222222'
CH1='c0000000-0000-0000-0000-0000000000c1'
CH2='c0000000-0000-0000-0000-0000000000c2'
DANGLING='d0000000-0000-0000-0000-0000000000d1'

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

TABLES="'channels','collection_query_events'"

# Columns, constraints and indexes of every table 019 touches, as sorted text.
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
for f in "${MIG019}" "${MIG019_DOWN}" "${INIT_CURRENT}"; do
  [ -f "${f}" ] || die "missing ${f}"
done
command -v docker >/dev/null 2>&1 || die "docker is required"
docker ps >/dev/null 2>&1 || die "docker daemon is not running (open -a Docker)"
[ -f "${RUNNER_JS}" ] || die "missing ${RUNNER_JS} — run 'npm run build' first"

BASE_INIT="${WORKDIR}/init.base.sql"
git -C "${REPO_ROOT}" show "${BASE_REF}:database/init.sql" > "${BASE_INIT}" 2>/dev/null \
  || die "cannot read ${BASE_REF}:database/init.sql — order B would be meaningless. Refusing to run."
grep -qi "CREATE TABLE IF NOT EXISTS x402_payments" "${BASE_INIT}" \
  || die "baseline is the WRONG ERA — it lacks 018 (x402_payments). Refusing to run."
if grep -qi "collection_query_events" "${BASE_INIT}"; then
  die "baseline is CONTAMINATED — ${BASE_REF}:init.sql already mentions collection_query_events (a FALSE PASS). Refusing to run."
fi
pass "baseline ${BASE_REF}:database/init.sql is the previous release (HAS 018, NO collection_query_events)"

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
# 2. Convergence: A (fresh) == B (baseline + 019) == R (baseline + compiled runner)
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
psql_file upgraded "${MIG019}"
dump_schema upgraded "${WORKDIR}/schema.upgraded"
pass "ORDER B (baseline init.sql + 019): applied"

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
if run_runner runner > "${WORKDIR}/runner1.log" 2>&1; then
  pass "ORDER R (baseline init.sql + compiled runner): every pending migration applied"
else
  fail "ORDER R: compiled runner FAILED"; tail -20 "${WORKDIR}/runner1.log"
fi
grep -q "019" "${WORKDIR}/runner1.log" \
  && pass "ORDER R: runner log lists 019 as applied" \
  || fail "ORDER R: runner log does not mention 019"
[ "$(psql_scalar runner "SELECT count(*) FROM schema_migrations WHERE version='019';")" = "1" ] \
  && pass "ORDER R: schema_migrations records 019" \
  || fail "ORDER R: schema_migrations has no 019 row"
dump_schema runner "${WORKDIR}/schema.runner"
psql_scalar runner "COPY (SELECT version, name, applied_at FROM schema_migrations ORDER BY version) TO STDOUT;" > "${WORKDIR}/sm1"
if run_runner runner > "${WORKDIR}/runner2.log" 2>&1 && grep -q "up to date" "${WORKDIR}/runner2.log"; then
  pass "ORDER R: second runner pass reports 'up to date'"
else
  fail "ORDER R: second runner pass did not report up to date"; tail -20 "${WORKDIR}/runner2.log"
fi
psql_scalar runner "COPY (SELECT version, name, applied_at FROM schema_migrations ORDER BY version) TO STDOUT;" > "${WORKDIR}/sm2"
compare "ORDER R: schema_migrations unchanged by the second pass" "${WORKDIR}/sm1" "${WORKDIR}/sm2"

compare "CONVERGENCE A==B: fresh init.sql and (baseline init.sql + 019) are schema-identical" \
  "${WORKDIR}/schema.fresh" "${WORKDIR}/schema.upgraded"
compare "CONVERGENCE A==R: fresh init.sql and (baseline init.sql + compiled runner) are schema-identical" \
  "${WORKDIR}/schema.fresh" "${WORKDIR}/schema.runner"
if diff -q "${WORKDIR}/schema.base" "${WORKDIR}/schema.fresh" >/dev/null; then
  fail "HARNESS: fresh schema is identical to the bare baseline — the dump cannot see 019"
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
compare "PG_DUMP A==B: pg_dump --schema-only of fresh and (baseline + 019) is identical" \
  "${WORKDIR}/dump.fresh" "${WORKDIR}/dump.upgraded"

# ---------------------------------------------------------------------------
# 3. Shape
# ---------------------------------------------------------------------------
[ "$(psql_scalar fresh "SELECT column_default FROM information_schema.columns WHERE table_name='channels' AND column_name='visibility';")" = "'private'::text" ] \
  && pass "channels.visibility defaults to 'private'" || fail "channels.visibility default is not 'private'"
[ "$(psql_scalar fresh "SELECT is_nullable FROM information_schema.columns WHERE table_name='channels' AND column_name='visibility';")" = "NO" ] \
  && pass "channels.visibility is NOT NULL" || fail "channels.visibility is nullable"
[ "$(psql_scalar fresh "SELECT column_default FROM information_schema.columns WHERE table_name='collection_query_events' AND column_name='id';")" \
  = "$(psql_scalar fresh "SELECT column_default FROM information_schema.columns WHERE table_name='ingest_jobs' AND column_name='id';")" ] \
  && pass "collection_query_events.id default matches ingest_jobs.id (uuid_generate_v4())" \
  || fail "collection_query_events.id default differs from ingest_jobs.id"
for idx in idx_collection_query_events_collection idx_collection_query_events_user idx_collection_query_events_ip_hash; do
  [ "$(psql_scalar fresh "SELECT count(*) FROM pg_indexes WHERE indexname='${idx}';")" = "1" ] \
    && pass "index ${idx} exists" || fail "index ${idx} is missing"
done
[ "$(psql_scalar fresh "SELECT indexdef FROM pg_indexes WHERE indexname='idx_collection_query_events_collection';")" \
  = "CREATE INDEX idx_collection_query_events_collection ON public.collection_query_events USING btree (collection_id, created_at)" ] \
  && pass "idx_collection_query_events_collection is (collection_id, created_at)" || fail "collection index has the wrong columns"

psql_db fresh >/dev/null <<SQL
INSERT INTO users (id, email, name, auth0_id) VALUES ('${U1}', 'u1@example.com', 'User One', 'auth0|u1');
INSERT INTO users (id, email, name, auth0_id) VALUES ('${U2}', 'u2@example.com', 'User Two', 'auth0|u2');
INSERT INTO channels (id, name, user_id, kind) VALUES ('${CH1}', 'CH1', '${U1}', 'collection');
SQL
[ "$(psql_scalar fresh "SELECT visibility FROM channels WHERE id='${CH1}';")" = "private" ] \
  && pass "a new channels row reads visibility 'private'" || fail "a new channels row is not private"
expect_ok    fresh "visibility accepts 'public'" "UPDATE channels SET visibility='public' WHERE id='${CH1}';"
expect_error fresh "CHECK rejects visibility='unlisted'" "UPDATE channels SET visibility='unlisted' WHERE id='${CH1}';"
expect_error fresh "NOT NULL rejects visibility=NULL" "UPDATE channels SET visibility=NULL WHERE id='${CH1}';"
expect_ok    fresh "an event row with defaults (fee 0, created_at now)" \
  "INSERT INTO collection_query_events (collection_id, caller_kind, user_id, outcome) VALUES ('${CH1}', 'key', '${U2}', 'free');"
[ "$(psql_scalar fresh "SELECT fee_usd_micros FROM collection_query_events LIMIT 1;")" = "0" ] \
  && pass "fee_usd_micros defaults to 0" || fail "fee_usd_micros default is not 0"
expect_ok    fresh "caller_kind accepts payer and anon; outcome accepts paid, uncharged, failed" \
  "INSERT INTO collection_query_events (collection_id, caller_kind, outcome, fee_usd_micros, payer_address, ip_hash) VALUES ('${CH1}', 'payer', 'paid', 20000, '0xabc', repeat('a',64)), ('${CH1}', 'anon', 'uncharged', 0, NULL, repeat('b',64)), ('${CH1}', 'anon', 'failed', 0, NULL, NULL);"
expect_error fresh "CHECK rejects caller_kind='robot'" \
  "INSERT INTO collection_query_events (collection_id, caller_kind, outcome) VALUES ('${CH1}', 'robot', 'free');"
expect_error fresh "CHECK rejects outcome='refunded'" \
  "INSERT INTO collection_query_events (collection_id, caller_kind, outcome) VALUES ('${CH1}', 'key', 'refunded');"
expect_error fresh "FK rejects an event for a collection that does not exist" \
  "INSERT INTO collection_query_events (collection_id, caller_kind, outcome) VALUES ('${DANGLING}', 'key', 'free');"
expect_error fresh "FK rejects an api_key_id that matches no key" \
  "INSERT INTO collection_query_events (collection_id, caller_kind, outcome, api_key_id) VALUES ('${CH1}', 'key', 'free', '${DANGLING}');"
expect_error fresh "FK rejects an x402_payment_id that matches no payment" \
  "INSERT INTO collection_query_events (collection_id, caller_kind, outcome, x402_payment_id) VALUES ('${CH1}', 'payer', 'paid', '${DANGLING}');"
psql_scalar fresh "DELETE FROM users WHERE id='${U2}';" >/dev/null
[ "$(psql_scalar fresh "SELECT count(*) FROM collection_query_events WHERE user_id IS NULL AND caller_kind='key';")" = "1" ] \
  && pass "ON DELETE SET NULL: deleting the caller's user kept its event, user_id NULL" \
  || fail "ON DELETE SET NULL did not behave on user_id"
psql_scalar fresh "DELETE FROM channels WHERE id='${CH1}';" >/dev/null
[ "$(psql_scalar fresh "SELECT count(*) FROM collection_query_events;")" = "0" ] \
  && pass "ON DELETE CASCADE: deleting the collection removed its events" \
  || fail "events survived their collection"

# ---------------------------------------------------------------------------
# 4. Seeded upgrade and idempotency
# ---------------------------------------------------------------------------
new_db seeded
psql_file seeded "${BASE_INIT}"
psql_db seeded >/dev/null <<SQL
INSERT INTO users (id, email, name, auth0_id) VALUES ('${U1}', 'u1@example.com', 'User One', 'auth0|u1');
INSERT INTO channels (id, name, user_id, kind) VALUES ('${CH1}', 'CH1', '${U1}', 'collection');
INSERT INTO channels (id, name, user_id) VALUES ('${CH2}', 'CH2', '${U1}');
SQL
if psql_file seeded "${MIG019}" 2>"${WORKDIR}/up1"; then
  pass "seeded: 019 applied over existing channels"
else
  fail "seeded: 019 FAILED :: $(grep -m1 ERROR "${WORKDIR}/up1" || true)"
fi
[ "$(psql_scalar seeded "SELECT string_agg(visibility, ',' ORDER BY id) FROM channels;")" = "private,private" ] \
  && pass "EXISTING channels and collections read 'private' after 019 (nothing becomes public by migration)" \
  || fail "existing rows are not all private"
psql_db seeded >/dev/null <<SQL
INSERT INTO collection_query_events (collection_id, caller_kind, outcome) VALUES ('${CH1}', 'anon', 'free');
CREATE TABLE _w AS
  SELECT 'channels' AS t, id::text AS id, xmin::text AS x FROM channels
  UNION ALL SELECT 'collection_query_events', id::text, xmin::text FROM collection_query_events
  UNION ALL SELECT 'users', id::text, xmin::text FROM users;
SQL
if psql_file seeded "${MIG019}" 2>"${WORKDIR}/re1"; then
  pass "IDEMPOTENCY: 019 re-applied without error"
else
  fail "IDEMPOTENCY: re-apply ERRORED :: $(grep -m1 ERROR "${WORKDIR}/re1" || true)"
fi
rewritten=$(psql_scalar seeded "SELECT count(*) FROM _w w WHERE w.x <> COALESCE(CASE w.t
    WHEN 'channels' THEN (SELECT xmin::text FROM channels WHERE id::text = w.id)
    WHEN 'collection_query_events' THEN (SELECT xmin::text FROM collection_query_events WHERE id::text = w.id)
    WHEN 'users' THEN (SELECT xmin::text FROM users WHERE id::text = w.id)
  END, 'gone');")
[ "${rewritten}" = "0" ] && pass "IDEMPOTENCY: re-apply physically rewrote ZERO rows (xmin witnesses)" \
                         || fail "IDEMPOTENCY: re-apply rewrote ${rewritten} row(s)"
psql_scalar seeded "DROP TABLE _w;" >/dev/null
dump_schema seeded "${WORKDIR}/schema.seeded"
compare "CONVERGENCE A==seeded: after re-apply the seeded DB still matches fresh init.sql" \
  "${WORKDIR}/schema.fresh" "${WORKDIR}/schema.seeded"

# ---------------------------------------------------------------------------
# 5. Rollback: refuses with events; otherwise restores the baseline; re-apply converges
# ---------------------------------------------------------------------------
dump_schema seeded "${WORKDIR}/schema.before_refusal"
if psql_file seeded "${MIG019_DOWN}" 2>"${WORKDIR}/dn0"; then
  fail "ROLLBACK GUARD: 019.down was ACCEPTED with event rows present"
else
  pass "ROLLBACK GUARD: 019.down refused with event rows present ($(grep -m1 -o 'refusing to roll back 019[^"]*' "${WORKDIR}/dn0" | head -c 90))"
fi
dump_schema seeded "${WORKDIR}/schema.after_refusal"
compare "ROLLBACK GUARD: the refused rollback changed nothing" \
  "${WORKDIR}/schema.before_refusal" "${WORKDIR}/schema.after_refusal"
psql_scalar seeded "DELETE FROM collection_query_events;" >/dev/null
psql_scalar seeded "UPDATE channels SET visibility='public' WHERE id='${CH1}';" >/dev/null

if psql_file seeded "${MIG019_DOWN}" 2>"${WORKDIR}/dn1"; then
  pass "ROLLBACK: 019.down applied without error (no event rows; a public collection present)"
else
  fail "ROLLBACK ERRORED :: $(grep -m1 ERROR "${WORKDIR}/dn1" || true)"
fi
dump_schema seeded "${WORKDIR}/schema.down"
compare "ROLLBACK: schema after 019.down == baseline init.sql schema" \
  "${WORKDIR}/schema.base" "${WORKDIR}/schema.down"
[ "$(psql_scalar seeded "SELECT count(*) FROM channels;")" = "2" ] \
  && pass "ROLLBACK: channels rows are kept" || fail "ROLLBACK removed channels rows"
if psql_file seeded "${MIG019}" 2>"${WORKDIR}/up2"; then
  pass "RE-APPLY after rollback: 019 applied"
else
  fail "RE-APPLY after rollback FAILED :: $(grep -m1 ERROR "${WORKDIR}/up2" || true)"
fi
[ "$(psql_scalar seeded "SELECT string_agg(visibility, ',' ORDER BY id) FROM channels;")" = "private,private" ] \
  && pass "RE-APPLY: the formerly public collection is private again (the safe side)" \
  || fail "RE-APPLY: visibility did not come back as private"
dump_schema seeded "${WORKDIR}/schema.reup"
compare "RE-APPLY after rollback: schema == fresh init.sql again" \
  "${WORKDIR}/schema.fresh" "${WORKDIR}/schema.reup"

echo
if [ "${FAILURES}" -eq 0 ]; then
  echo "=== ALL CHECKS PASSED — 019 validated: fresh, baseline+psql, baseline+compiled runner, pg_dump, shape, seeded, idempotency, rollback ==="
  exit 0
fi
echo "=== ${FAILURES} CHECK(S) FAILED ==="
exit 1
