#!/usr/bin/env bash
#
# validate-migration-018.sh — Docker validation for migration 018 (T3-P1, x402 schema +
# collection tokens).
#
# ##############################################################################
# # THIS SCRIPT NEVER TOUCHES A REAL DATABASE.                                 #
# #                                                                            #
# # It only ever talks to a DISPOSABLE postgres:15 container named             #
# # `migtest018`, which it creates and destroys itself. It reads no DB env      #
# # vars from the caller, opens no connection to the cluster, and runs no       #
# # kubectl. Migration 018 is applied to production ONLY by the api-service     #
# # init container, at the operator's deploy gate. Do not add a "convenience"  #
# # flag to point this at a real DB.                                            #
# ##############################################################################
#
# What it proves:
#   0. The baseline init.sql is genuinely the previous release (has transcript_cache
#      from 017, lacks x402_payments).
#   1. Schema convergence (columns, constraints, indexes of every table 018 touches)
#      across:
#        A  fresh working-tree init.sql
#        B  main init.sql + 018 (psql)
#        R  main init.sql + the COMPILED runner (dist/database/migrate.js) — the
#           init-container path. A second runner pass is a no-op.
#      and the harness can tell schemas apart (A differs from the bare baseline).
#   2. Shape: the users.user_kind, x402_payments.status (incl. 'unknown', ruling R8) and
#      token_transactions.transaction_type (incl. 'x402_credit', R2) CHECKs;
#      UNIQUE (network, nonce) and UNIQUE tx_hash; the FK 015 deferred
#      (fk_ingest_jobs_x402_payment, ON DELETE SET NULL); collection_tokens token_hash
#      UNIQUE and ON DELETE CASCADE from channels; id defaults match ingest_jobs; the
#      users.trial_tokens_remaining default is untouched.
#   3. Seeded upgrade: an existing user gets user_kind 'person'; a planted dangling
#      ingest_jobs.x402_payment_id is nulled before the FK; nothing else is rewritten.
#   4. Idempotency: re-applying 018 to a seeded database errors on nothing and physically
#      rewrites ZERO rows (xmin witnesses).
#   5. Rollback: 018.down REFUSES while an x402_payer exists (and changes nothing);
#      without one it restores the main schema exactly; re-applying converges on A.
#
# Usage:
#   npm run build                                  # emits dist/database/migrate.js
#   bash scripts/validate-migration-018.sh

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MIG018="${REPO_ROOT}/database/migrations/018_x402.sql"
MIG018_DOWN="${REPO_ROOT}/database/migrations/018_x402.down.sql"
INIT_CURRENT="${REPO_ROOT}/database/init.sql"
RUNNER_JS="${REPO_ROOT}/dist/database/migrate.js"

CONTAINER="migtest018"
WORKDIR="$(mktemp -d)"
FAILURES=0

U1='11111111-1111-1111-1111-111111111111'
U2='22222222-2222-2222-2222-222222222222'
CH1='c0000000-0000-0000-0000-0000000000c1'
J1='b0000000-0000-0000-0000-0000000000b1'
J2='b0000000-0000-0000-0000-0000000000b2'
DANGLING='d0000000-0000-0000-0000-0000000000d1'
ADDR='0x94d3000000000000000000000000000000f718'
NONCE1='0x1111111111111111111111111111111111111111111111111111111111111111'
NONCE2='0x2222222222222222222222222222222222222222222222222222222222222222'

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

TABLES="'users','channels','ingest_jobs','token_transactions','x402_payments','collection_tokens'"

# Columns, constraints and indexes of every table 018 touches, as sorted text.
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
for f in "${MIG018}" "${MIG018_DOWN}" "${INIT_CURRENT}"; do
  [ -f "${f}" ] || die "missing ${f}"
done
command -v docker >/dev/null 2>&1 || die "docker is required"
docker ps >/dev/null 2>&1 || die "docker daemon is not running (open -a Docker)"
[ -f "${RUNNER_JS}" ] || die "missing ${RUNNER_JS} — run 'npm run build' first"

BASE_INIT="${WORKDIR}/init.main.sql"
git -C "${REPO_ROOT}" show main:database/init.sql > "${BASE_INIT}" 2>/dev/null \
  || die "cannot read main:database/init.sql — order B would be meaningless. Refusing to run."
grep -qi "CREATE TABLE IF NOT EXISTS transcript_cache" "${BASE_INIT}" \
  || die "baseline is the WRONG ERA — it lacks 017 (transcript_cache). Refusing to run."
if grep -qi "x402_payments" "${BASE_INIT}"; then
  die "baseline is CONTAMINATED — main:init.sql already mentions x402_payments, so order B would be a \
second copy of order A (a FALSE PASS). Refusing to run."
fi
pass "baseline main:database/init.sql is the previous release (HAS 017, NO x402_payments)"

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
# 2. Convergence: A (fresh) == B (main + 018) == R (main + compiled runner)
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
psql_file upgraded "${MIG018}"
dump_schema upgraded "${WORKDIR}/schema.upgraded"
pass "ORDER B (main init.sql + 018): applied"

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
grep -q "018" "${WORKDIR}/runner1.log" \
  && pass "ORDER R: runner log lists 018 as applied" \
  || fail "ORDER R: runner log does not mention 018"
[ "$(psql_scalar runner "SELECT count(*) FROM schema_migrations WHERE version='018';")" = "1" ] \
  && pass "ORDER R: schema_migrations records 018" \
  || fail "ORDER R: schema_migrations has no 018 row"
dump_schema runner "${WORKDIR}/schema.runner"
psql_scalar runner "COPY (SELECT version, name, applied_at FROM schema_migrations ORDER BY version) TO STDOUT;" > "${WORKDIR}/sm1"
if run_runner runner > "${WORKDIR}/runner2.log" 2>&1 && grep -q "up to date" "${WORKDIR}/runner2.log"; then
  pass "ORDER R: second runner pass reports 'up to date'"
else
  fail "ORDER R: second runner pass did not report up to date"; tail -20 "${WORKDIR}/runner2.log"
fi
psql_scalar runner "COPY (SELECT version, name, applied_at FROM schema_migrations ORDER BY version) TO STDOUT;" > "${WORKDIR}/sm2"
compare "ORDER R: schema_migrations unchanged by the second pass" "${WORKDIR}/sm1" "${WORKDIR}/sm2"

compare "CONVERGENCE A==B: fresh init.sql and (main init.sql + 018) are schema-identical" \
  "${WORKDIR}/schema.fresh" "${WORKDIR}/schema.upgraded"
compare "CONVERGENCE A==R: fresh init.sql and (main init.sql + compiled runner) are schema-identical" \
  "${WORKDIR}/schema.fresh" "${WORKDIR}/schema.runner"
if diff -q "${WORKDIR}/schema.base" "${WORKDIR}/schema.fresh" >/dev/null; then
  fail "HARNESS: fresh schema is identical to the bare baseline — the dump cannot see 018"
else
  pass "HARNESS: the dump distinguishes the baseline from A ($(diff "${WORKDIR}/schema.base" "${WORKDIR}/schema.fresh" | grep -c '^>') new lines)"
fi

# ---------------------------------------------------------------------------
# 3. Shape
# ---------------------------------------------------------------------------
fkdef=$(psql_scalar fresh "SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname='fk_ingest_jobs_x402_payment';")
[ "${fkdef}" = "FOREIGN KEY (x402_payment_id) REFERENCES x402_payments(id) ON DELETE SET NULL" ] \
  && pass "FK fk_ingest_jobs_x402_payment (deferred from 015): ${fkdef}" \
  || fail "FK fk_ingest_jobs_x402_payment is '${fkdef}'"
[ "$(psql_scalar fresh "SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname='x402_payments_nonce_unique';")" \
  = "UNIQUE (network, nonce)" ] \
  && pass "UNIQUE x402_payments_nonce_unique is (network, nonce)" \
  || fail "nonce UNIQUE is not (network, nonce)"
for t in x402_payments collection_tokens; do
  [ "$(psql_scalar fresh "SELECT column_default FROM information_schema.columns WHERE table_name='${t}' AND column_name='id';")" \
    = "$(psql_scalar fresh "SELECT column_default FROM information_schema.columns WHERE table_name='ingest_jobs' AND column_name='id';")" ] \
    && pass "${t}.id default matches ingest_jobs.id (uuid_generate_v4())" \
    || fail "${t}.id default differs from ingest_jobs.id"
done
[ "$(psql_scalar fresh "SELECT column_default FROM information_schema.columns WHERE table_name='users' AND column_name='trial_tokens_remaining';")" = "10000" ] \
  && pass "users.trial_tokens_remaining default is still 10000 (real users keep their trial)" \
  || fail "users.trial_tokens_remaining default changed"

psql_db fresh >/dev/null <<SQL
INSERT INTO users (id, email, name, auth0_id) VALUES ('${U1}', 'u1@example.com', 'User One', 'auth0|u1');
INSERT INTO channels (id, name, user_id, kind) VALUES ('${CH1}', 'CH1', '${U1}', 'collection');
INSERT INTO ingest_jobs (id, user_id, channel_id, status) VALUES ('${J1}', '${U1}', '${CH1}', 'queued');
SQL
[ "$(psql_scalar fresh "SELECT user_kind FROM users WHERE id='${U1}';")" = "person" ] \
  && pass "users.user_kind defaults to 'person'" || fail "users.user_kind default is not 'person'"
expect_ok    fresh "users.user_kind accepts 'x402_payer'" \
  "INSERT INTO users (id, email, name, auth0_id, user_kind, trial_tokens_remaining) VALUES ('${U2}', 'x402+${ADDR}@x402.invalid', 'x402 payer', 'x402|eip155:84532:${ADDR}', 'x402_payer', 0);"
expect_error fresh "CHECK rejects user_kind='robot'" \
  "UPDATE users SET user_kind='robot' WHERE id='${U1}';"
PAY_COLS="payer_user_id, network, payer_address, asset, amount_atomic, pay_to, resource, status, nonce, raw_requirements"
PAY_VALS="'${U2}', 'eip155:84532', '${ADDR}', '0x036CbD53842c5426634e7929541eC2318f3dCF7e', 1000000, '${ADDR}', 'https://llmexpert.io/v1/transcribe'"
expect_ok    fresh "x402_payments accepts a verified row (scheme defaults to 'exact')" \
  "INSERT INTO x402_payments (${PAY_COLS}) VALUES (${PAY_VALS}, 'verified', '${NONCE1}', '{}');"
[ "$(psql_scalar fresh "SELECT scheme FROM x402_payments WHERE nonce='${NONCE1}';")" = "exact" ] \
  && pass "x402_payments.scheme default 'exact'" || fail "x402_payments.scheme default is not 'exact'"
expect_ok    fresh "R8: status accepts 'unknown'" \
  "INSERT INTO x402_payments (${PAY_COLS}) VALUES (${PAY_VALS}, 'unknown', '${NONCE2}', '{}');"
expect_error fresh "CHECK rejects status='pending'" \
  "INSERT INTO x402_payments (${PAY_COLS}) VALUES (${PAY_VALS}, 'pending', '0x33', '{}');"
expect_error fresh "UNIQUE rejects the same nonce twice on one network (the idempotency key)" \
  "INSERT INTO x402_payments (${PAY_COLS}) VALUES (${PAY_VALS}, 'verified', '${NONCE1}', '{}');"
expect_ok    fresh "the same nonce on another network is a different payment" \
  "INSERT INTO x402_payments (payer_user_id, network, payer_address, asset, amount_atomic, pay_to, resource, status, nonce, raw_requirements) VALUES ('${U2}', 'eip155:8453', '${ADDR}', '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', 1000000, '${ADDR}', 'r', 'verified', '${NONCE1}', '{}');"
expect_ok    fresh "tx_hash may be set once" \
  "UPDATE x402_payments SET tx_hash='0xabc', status='settled' WHERE network='eip155:84532' AND nonce='${NONCE1}';"
expect_error fresh "UNIQUE rejects a second payment with the same tx_hash" \
  "UPDATE x402_payments SET tx_hash='0xabc' WHERE network='eip155:84532' AND nonce='${NONCE2}';"
expect_error fresh "NOT NULL: raw_requirements is required" \
  "INSERT INTO x402_payments (payer_user_id, network, payer_address, asset, amount_atomic, pay_to, resource, status, nonce) VALUES ('${U2}', 'eip155:84532', '${ADDR}', 'a', 1, 'p', 'r', 'verified', '0x44');"
expect_error fresh "ON DELETE RESTRICT: a payer with payments cannot be deleted" \
  "DELETE FROM users WHERE id='${U2}';"
expect_error fresh "FK rejects an ingest_jobs.x402_payment_id that matches no payment" \
  "UPDATE ingest_jobs SET x402_payment_id='${DANGLING}' WHERE id='${J1}';"
expect_ok    fresh "FK accepts a real payment id" \
  "UPDATE ingest_jobs SET x402_payment_id=(SELECT id FROM x402_payments WHERE nonce='${NONCE2}') WHERE id='${J1}';"
expect_ok    fresh "R2: token_transactions accepts an 'x402_credit' row linked to the payment" \
  "INSERT INTO token_transactions (user_id, transaction_type, tokens, x402_payment_id) VALUES ('${U2}', 'x402_credit', 1000, (SELECT id FROM x402_payments WHERE nonce='${NONCE2}'));"
expect_ok    fresh "token_transactions still accepts 'ingest'" \
  "INSERT INTO token_transactions (user_id, transaction_type, tokens, ingest_job_id) VALUES ('${U1}', 'ingest', -10, '${J1}');"
expect_error fresh "CHECK rejects transaction_type='x402_debit'" \
  "INSERT INTO token_transactions (user_id, transaction_type, tokens) VALUES ('${U1}', 'x402_debit', 1);"
psql_scalar fresh "DELETE FROM x402_payments WHERE nonce='${NONCE2}';" >/dev/null
[ "$(psql_scalar fresh "SELECT COALESCE(x402_payment_id::text,'NULL') FROM ingest_jobs WHERE id='${J1}';")|$(psql_scalar fresh "SELECT count(*) FROM token_transactions WHERE transaction_type='x402_credit' AND x402_payment_id IS NULL;")" = "NULL|1" ] \
  && pass "ON DELETE SET NULL: deleting the payment nulled ingest_jobs and token_transactions links (the credit row stays)" \
  || fail "ON DELETE SET NULL did not behave on ingest_jobs / token_transactions"
TOKHASH=$(printf 'ct_example' | shasum -a 256 | cut -d' ' -f1)
expect_ok    fresh "collection_tokens accepts a 64-hex hash" \
  "INSERT INTO collection_tokens (collection_id, token_hash) VALUES ('${CH1}', '${TOKHASH}');"
expect_error fresh "UNIQUE rejects the same token hash twice" \
  "INSERT INTO collection_tokens (collection_id, token_hash) VALUES ('${CH1}', '${TOKHASH}');"
expect_error fresh "FK rejects a token for a channel that does not exist" \
  "INSERT INTO collection_tokens (collection_id, token_hash) VALUES ('${DANGLING}', repeat('a', 64));"
expect_ok    fresh "channels.last_accessed_at can be touched" \
  "UPDATE channels SET last_accessed_at = NOW() WHERE id='${CH1}';"
psql_scalar fresh "DELETE FROM channels WHERE id='${CH1}';" >/dev/null
[ "$(psql_scalar fresh "SELECT count(*) FROM collection_tokens;")" = "0" ] \
  && pass "ON DELETE CASCADE: deleting the collection removed its tokens" \
  || fail "collection_tokens survived their collection"

# ---------------------------------------------------------------------------
# 4. Seeded upgrade: existing user default, dangling-id cleanup, idempotent re-apply
# ---------------------------------------------------------------------------
new_db seeded
psql_file seeded "${BASE_INIT}"
psql_db seeded >/dev/null <<SQL
INSERT INTO users (id, email, name, auth0_id) VALUES ('${U1}', 'u1@example.com', 'User One', 'auth0|u1');
INSERT INTO channels (id, name, user_id, kind) VALUES ('${CH1}', 'CH1', '${U1}', 'collection');
INSERT INTO ingest_jobs (id, user_id, channel_id, status, x402_payment_id) VALUES ('${J1}', '${U1}', '${CH1}', 'queued', '${DANGLING}');
INSERT INTO ingest_jobs (id, user_id, channel_id, status) VALUES ('${J2}', '${U1}', '${CH1}', 'queued');
INSERT INTO token_transactions (user_id, transaction_type, tokens) VALUES ('${U1}', 'purchase', 500);
SQL
[ "$(psql_scalar seeded "SELECT count(*) FROM ingest_jobs WHERE x402_payment_id='${DANGLING}';")" = "1" ] \
  && pass "SEED SANITY: a dangling x402_payment_id is planted (no FK before 018)" \
  || die "SEED SANITY: the dangling id was not planted — the cleanup assertion would be vacuous"
psql_scalar seeded "CREATE TABLE _w_j2 AS SELECT xmin::text AS x FROM ingest_jobs WHERE id='${J2}';" >/dev/null
if psql_file seeded "${MIG018}" 2>"${WORKDIR}/up1"; then
  pass "seeded: 018 applied over a dangling id (the FK could be added)"
else
  fail "seeded: 018 FAILED :: $(grep -m1 ERROR "${WORKDIR}/up1" || true)"
fi
[ "$(psql_scalar seeded "SELECT user_kind FROM users WHERE id='${U1}';")" = "person" ] \
  && pass "an EXISTING user reads user_kind 'person' after 018" || fail "existing user's user_kind is not 'person'"
[ "$(psql_scalar seeded "SELECT trial_tokens_remaining FROM users WHERE id='${U1}';")" = "10000" ] \
  && pass "an existing user's trial balance is untouched" || fail "existing user's trial balance changed"
[ "$(psql_scalar seeded "SELECT COALESCE(x402_payment_id::text,'NULL') FROM ingest_jobs WHERE id='${J1}';")" = "NULL" ] \
  && pass "CLEANUP: the pre-FK UPDATE nulled the dangling x402_payment_id" \
  || fail "CLEANUP: the dangling id survived"
[ "$(psql_scalar seeded "SELECT count(*) FROM ingest_jobs j JOIN _w_j2 w ON true WHERE j.id='${J2}' AND j.xmin::text<>w.x;")" = "0" ] \
  && pass "CLEANUP: a job with no payment id was not rewritten" || fail "CLEANUP rewrote an unrelated job"
psql_scalar seeded "DROP TABLE _w_j2;" >/dev/null

psql_db seeded >/dev/null <<SQL
INSERT INTO collection_tokens (collection_id, token_hash) VALUES ('${CH1}', repeat('b', 64));
UPDATE channels SET last_accessed_at = NOW() WHERE id = '${CH1}';
CREATE TABLE _w AS
  SELECT 'users' AS t, id::text AS id, xmin::text AS x FROM users
  UNION ALL SELECT 'channels', id::text, xmin::text FROM channels
  UNION ALL SELECT 'ingest_jobs', id::text, xmin::text FROM ingest_jobs
  UNION ALL SELECT 'token_transactions', id::text, xmin::text FROM token_transactions
  UNION ALL SELECT 'collection_tokens', id::text, xmin::text FROM collection_tokens;
SQL
if psql_file seeded "${MIG018}" 2>"${WORKDIR}/re1"; then
  pass "IDEMPOTENCY: 018 re-applied without error"
else
  fail "IDEMPOTENCY: re-apply ERRORED :: $(grep -m1 ERROR "${WORKDIR}/re1" || true)"
fi
rewritten=$(psql_scalar seeded "SELECT count(*) FROM _w w WHERE w.x <> COALESCE(CASE w.t
    WHEN 'users' THEN (SELECT xmin::text FROM users WHERE id::text = w.id)
    WHEN 'channels' THEN (SELECT xmin::text FROM channels WHERE id::text = w.id)
    WHEN 'ingest_jobs' THEN (SELECT xmin::text FROM ingest_jobs WHERE id::text = w.id)
    WHEN 'token_transactions' THEN (SELECT xmin::text FROM token_transactions WHERE id::text = w.id)
    WHEN 'collection_tokens' THEN (SELECT xmin::text FROM collection_tokens WHERE id::text = w.id)
  END, 'gone');")
[ "${rewritten}" = "0" ] && pass "IDEMPOTENCY: re-apply physically rewrote ZERO rows across 5 tables (xmin witnesses)" \
                         || fail "IDEMPOTENCY: re-apply rewrote ${rewritten} row(s)"
psql_scalar seeded "DROP TABLE _w;" >/dev/null
dump_schema seeded "${WORKDIR}/schema.seeded"
compare "CONVERGENCE A==seeded: after re-apply the seeded DB still matches fresh init.sql" \
  "${WORKDIR}/schema.fresh" "${WORKDIR}/schema.seeded"

# ---------------------------------------------------------------------------
# 5. Rollback: refuses with a payer; otherwise restores main; re-apply converges
# ---------------------------------------------------------------------------
psql_scalar seeded "INSERT INTO users (id, email, name, auth0_id, user_kind, trial_tokens_remaining) VALUES ('${U2}', 'x402+${ADDR}@x402.invalid', 'x402 payer', 'x402|eip155:84532:${ADDR}', 'x402_payer', 0);" >/dev/null
dump_schema seeded "${WORKDIR}/schema.before_refusal"
if psql_file seeded "${MIG018_DOWN}" 2>"${WORKDIR}/dn0"; then
  fail "ROLLBACK GUARD: 018.down was ACCEPTED with an x402_payer present"
else
  pass "ROLLBACK GUARD: 018.down refused with an x402_payer present ($(grep -m1 -o 'refusing to roll back 018[^"]*' "${WORKDIR}/dn0" | head -c 90))"
fi
dump_schema seeded "${WORKDIR}/schema.after_refusal"
compare "ROLLBACK GUARD: the refused rollback changed nothing" \
  "${WORKDIR}/schema.before_refusal" "${WORKDIR}/schema.after_refusal"
psql_scalar seeded "DELETE FROM users WHERE id='${U2}';" >/dev/null

users_before=$(psql_scalar seeded "SELECT count(*) FROM users;")
if psql_file seeded "${MIG018_DOWN}" 2>"${WORKDIR}/dn1"; then
  pass "ROLLBACK: 018.down applied without error (no payer, no x402_credit row)"
else
  fail "ROLLBACK ERRORED :: $(grep -m1 ERROR "${WORKDIR}/dn1" || true)"
fi
dump_schema seeded "${WORKDIR}/schema.down"
compare "ROLLBACK: schema after 018.down == main init.sql schema" \
  "${WORKDIR}/schema.base" "${WORKDIR}/schema.down"
[ "$(psql_scalar seeded "SELECT count(*) FROM users;")" = "${users_before}" ] \
  && pass "ROLLBACK: users rows are kept" || fail "ROLLBACK removed users rows"
if psql_file seeded "${MIG018}" 2>"${WORKDIR}/up2"; then
  pass "RE-APPLY after rollback: 018 applied"
else
  fail "RE-APPLY after rollback FAILED :: $(grep -m1 ERROR "${WORKDIR}/up2" || true)"
fi
dump_schema seeded "${WORKDIR}/schema.reup"
compare "RE-APPLY after rollback: schema == fresh init.sql again" \
  "${WORKDIR}/schema.fresh" "${WORKDIR}/schema.reup"

echo
if [ "${FAILURES}" -eq 0 ]; then
  echo "=== ALL CHECKS PASSED — 018 validated: fresh, main+psql, main+compiled runner, shape, seeded, idempotency, rollback ==="
  exit 0
fi
echo "=== ${FAILURES} CHECK(S) FAILED ==="
exit 1
