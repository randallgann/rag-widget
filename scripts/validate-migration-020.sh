#!/usr/bin/env bash
#
# validate-migration-020.sh — Docker validation for migration 020 (Issue #34 P1: one prepaid
# wallet in USD micros, with the R1 top-up to $5).
#
# ##############################################################################
# # THIS SCRIPT NEVER TOUCHES A REAL DATABASE.                                 #
# #                                                                            #
# # It only ever talks to a DISPOSABLE postgres:15 container named             #
# # `migtest020`, which it creates and destroys itself. It reads no DB env      #
# # vars from the caller, opens no connection to the cluster, and runs no       #
# # kubectl. Migration 020 is applied to production ONLY by the api-service     #
# # init container, at the operator's deploy gate (an owner-gated backfill).    #
# ##############################################################################
#
# What it proves (ISSUE_34_BILLING_DOLLARS.md §1.2, §3 R1):
#   0. The baseline init.sql (BASE_REF, default origin/main) is the previous release: it has
#      019 (collection_query_events) and lacks users.balance_usd_micros.
#   1. Convergence: A fresh working-tree init.sql == B baseline init.sql + 020 (psql) ==
#      R baseline init.sql + the COMPILED runner; a second runner pass is a no-op; pg_dump of
#      A and B is identical. The seeded demo account converges in DATA too.
#   2. Shape: the new columns, CHECKs, partial unique indexes and the widened
#      transaction_type CHECK.
#   3. Backfill (R1 fixtures on the baseline): 0 tokens -> $5; a 10,000-token trial ($3.16)
#      -> $5; 20,000 tokens ($6.32) untouched; an x402 payer converted, no top-up; the demo
#      account converted, no top-up; payment_required cleared when the balance is > 0 and
#      kept when it is 0; ledger rows and api-key budgets converted at 316 micros per token.
#   4. Idempotency: 020 re-applied rewrites ZERO rows (xmin witnesses) and grants nothing.
#   5. Rollback: 020.down REFUSES once a dollar-only row exists (a chat_fee) and changes
#      nothing; without one it restores the baseline schema exactly and keeps the old token
#      balances; 020 re-applies and converges again.
#
# Usage:
#   npm run build                                  # emits dist/database/migrate.js
#   bash scripts/validate-migration-020.sh

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MIG020="${REPO_ROOT}/database/migrations/020_wallet_usd_micros.sql"
MIG020_DOWN="${REPO_ROOT}/database/migrations/020_wallet_usd_micros.down.sql"
INIT_CURRENT="${REPO_ROOT}/database/init.sql"
RUNNER_JS="${REPO_ROOT}/dist/database/migrate.js"
BASE_REF="${BASE_REF:-origin/main}"

CONTAINER="migtest020"
WORKDIR="$(mktemp -d)"
FAILURES=0

DEMO='00000000-0000-0000-0000-000000000001'
UZ='a0000000-0000-0000-0000-0000000000a1'   # 0 tokens                 -> $5.00
UT='a0000000-0000-0000-0000-0000000000a2'   # 10,000-token trial       -> $3.16 -> $5.00
UR='a0000000-0000-0000-0000-0000000000a3'   # 20,000 paid tokens       -> $6.32, untouched
UX='a0000000-0000-0000-0000-0000000000a4'   # x402 payer, 317 tokens   -> $0.100172, no top-up
UP='a0000000-0000-0000-0000-0000000000a5'   # payment_required, 0      -> $5.00, status 'none'
UQ='a0000000-0000-0000-0000-0000000000a6'   # x402 payer, payment_required, 0 -> $0, status kept
K1='b0000000-0000-0000-0000-0000000000b1'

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

expect_eq() {
  local db="$1" label="$2" sql="$3" want="$4" got
  got="$(psql_scalar "${db}" "${sql}")"
  if [ "${got}" = "${want}" ]; then pass "${label}"; else fail "${label} :: want '${want}', got '${got}'"; fi
}
expect_ok() {
  local db="$1" label="$2" sql="$3"
  if psql_scalar "${db}" "${sql}" >/dev/null 2>"${WORKDIR}/err"; then pass "${label}"
  else fail "${label} :: $(grep -m1 ERROR "${WORKDIR}/err" | head -c 300 || true)"; fi
}
expect_error() {
  local db="$1" label="$2" sql="$3"
  if psql_scalar "${db}" "${sql}" >/dev/null 2>"${WORKDIR}/err"; then fail "${label} :: statement was ACCEPTED"
  else pass "${label} ($(grep -m1 -o 'violates [a-z ]* constraint "[a-z0-9_]*"' "${WORKDIR}/err" || grep -m1 -o 'ERROR:.*' "${WORKDIR}/err" | head -c 120))"; fi
}

TABLES="'users','token_transactions','programmatic_api_keys','widgets'"

dump_schema() {
  local db="$1" out="$2"
  psql_scalar "${db}" "COPY (
    SELECT 'col|' || table_name || '|' || column_name || '|' || data_type || '|'
           || COALESCE(character_maximum_length::text,'-') || '|' || is_nullable
           || '|' || COALESCE(column_default,'-')
    FROM information_schema.columns
    WHERE table_schema='public' AND table_name IN (${TABLES})
    UNION ALL
    SELECT 'con|' || rel.relname || '|' || con.conname || '|' || pg_get_constraintdef(con.oid)
    FROM pg_constraint con JOIN pg_class rel ON rel.oid = con.conrelid
    WHERE rel.relname IN (${TABLES})
    UNION ALL
    SELECT 'idx|' || tablename || '|' || indexname || '|' || indexdef
    FROM pg_indexes
    WHERE schemaname='public' AND tablename IN (${TABLES})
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
for f in "${MIG020}" "${MIG020_DOWN}" "${INIT_CURRENT}"; do
  [ -f "${f}" ] || die "missing ${f}"
done
command -v docker >/dev/null 2>&1 || die "docker is required"
docker ps >/dev/null 2>&1 || die "docker daemon is not running (open -a Docker)"
[ -f "${RUNNER_JS}" ] || die "missing ${RUNNER_JS} — run 'npm run build' first"

BASE_INIT="${WORKDIR}/init.base.sql"
git -C "${REPO_ROOT}" show "${BASE_REF}:database/init.sql" > "${BASE_INIT}" 2>/dev/null \
  || die "cannot read ${BASE_REF}:database/init.sql — order B would be meaningless. Refusing to run."
grep -qi "CREATE TABLE IF NOT EXISTS collection_query_events" "${BASE_INIT}" \
  || die "baseline is the WRONG ERA — it lacks 019 (collection_query_events). Refusing to run."
if grep -qi "balance_usd_micros" "${BASE_INIT}"; then
  die "baseline is CONTAMINATED — ${BASE_REF}:init.sql already mentions balance_usd_micros (a FALSE PASS). Refusing to run."
fi
pass "baseline ${BASE_REF}:database/init.sql is the previous release (HAS 019, NO balance_usd_micros)"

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
# 2. Convergence: A (fresh) == B (baseline + 020) == R (baseline + compiled runner)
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
psql_file upgraded "${MIG020}"
dump_schema upgraded "${WORKDIR}/schema.upgraded"
pass "ORDER B (baseline init.sql + 020): applied"

RUNNER_DIR="${WORKDIR}/runner"
mkdir -p "${RUNNER_DIR}/migrations"
cp "${RUNNER_JS}" "${RUNNER_DIR}/migrate.js"
cp "${REPO_ROOT}"/database/migrations/*.sql "${RUNNER_DIR}/migrations/"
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
expect_eq runner "ORDER R: schema_migrations records 020" \
  "SELECT count(*) FROM schema_migrations WHERE version='020';" "1"
dump_schema runner "${WORKDIR}/schema.runner"
psql_scalar runner "COPY (SELECT version, name, applied_at FROM schema_migrations ORDER BY version) TO STDOUT;" > "${WORKDIR}/sm1"
if run_runner runner > "${WORKDIR}/runner2.log" 2>&1 && grep -q "up to date" "${WORKDIR}/runner2.log"; then
  pass "ORDER R: second runner pass reports 'up to date'"
else
  fail "ORDER R: second runner pass did not report up to date"; tail -20 "${WORKDIR}/runner2.log"
fi
psql_scalar runner "COPY (SELECT version, name, applied_at FROM schema_migrations ORDER BY version) TO STDOUT;" > "${WORKDIR}/sm2"
compare "ORDER R: schema_migrations unchanged by the second pass" "${WORKDIR}/sm1" "${WORKDIR}/sm2"

compare "CONVERGENCE A==B: fresh init.sql and (baseline init.sql + 020) are schema-identical" \
  "${WORKDIR}/schema.fresh" "${WORKDIR}/schema.upgraded"
compare "CONVERGENCE A==R: fresh init.sql and (baseline init.sql + compiled runner) are schema-identical" \
  "${WORKDIR}/schema.fresh" "${WORKDIR}/schema.runner"
if diff -q "${WORKDIR}/schema.base" "${WORKDIR}/schema.fresh" >/dev/null; then
  fail "HARNESS: fresh schema is identical to the bare baseline — the dump cannot see 020"
else
  pass "HARNESS: the dump distinguishes the baseline from A ($(diff "${WORKDIR}/schema.base" "${WORKDIR}/schema.fresh" | grep -c '^>') new lines)"
fi

pgdump() { docker exec "${CONTAINER}" pg_dump -U postgres --schema-only --no-owner "$1" \
  | grep -v '^--' | grep -v '^SET \|^SELECT pg_catalog' | grep -v '^\\\(un\)\{0,1\}restrict ' | sed '/^$/d'; }
pgdump fresh > "${WORKDIR}/dump.fresh"
pgdump upgraded > "${WORKDIR}/dump.upgraded"
compare "PG_DUMP A==B: pg_dump --schema-only of fresh and (baseline + 020) is identical" \
  "${WORKDIR}/dump.fresh" "${WORKDIR}/dump.upgraded"

# The seeded demo account (and any other seeded user) converges in data too.
# Keyed by auth0_id: a seed row without a fixed id gets a fresh uuid in each database.
seeded_users() { psql_scalar "$1" "COPY (SELECT u.auth0_id, u.balance_usd_micros, u.subscription_status,
    (SELECT string_agg(t.transaction_type || ':' || t.amount_usd_micros, ',' ORDER BY t.transaction_type)
       FROM token_transactions t WHERE t.user_id = u.id)
  FROM users u ORDER BY u.auth0_id) TO STDOUT;"; }
seeded_users fresh > "${WORKDIR}/users.fresh"
seeded_users upgraded > "${WORKDIR}/users.upgraded"
compare "DATA A==B: seeded users (balance, status, ledger) match between fresh and baseline + 020" \
  "${WORKDIR}/users.fresh" "${WORKDIR}/users.upgraded"
expect_eq fresh "the demo account is converted (10,000 trial tokens = 3,160,000 micros) and NOT topped up" \
  "SELECT balance_usd_micros FROM users WHERE id='${DEMO}';" "3160000"

# ---------------------------------------------------------------------------
# 3. Shape
# ---------------------------------------------------------------------------
expect_eq fresh "users.balance_usd_micros is bigint NOT NULL DEFAULT 0" \
  "SELECT data_type || '|' || is_nullable || '|' || column_default FROM information_schema.columns WHERE table_name='users' AND column_name='balance_usd_micros';" \
  "bigint|NO|0"
expect_eq fresh "token_transactions.tokens is nullable" \
  "SELECT is_nullable FROM information_schema.columns WHERE table_name='token_transactions' AND column_name='tokens';" "YES"
expect_eq fresh "token_transactions.amount_usd_micros is bigint" \
  "SELECT data_type FROM information_schema.columns WHERE table_name='token_transactions' AND column_name='amount_usd_micros';" "bigint"
expect_eq fresh "programmatic_api_keys.budget_usd_micros_period is bigint" \
  "SELECT data_type FROM information_schema.columns WHERE table_name='programmatic_api_keys' AND column_name='budget_usd_micros_period';" "bigint"
expect_eq fresh "widgets.daily_cap_usd_micros is bigint" \
  "SELECT data_type FROM information_schema.columns WHERE table_name='widgets' AND column_name='daily_cap_usd_micros';" "bigint"
for idx in uq_token_transactions_stripe_checkout_session uq_token_transactions_idempotency_key idx_token_transactions_widget; do
  expect_eq fresh "index ${idx} exists" "SELECT count(*) FROM pg_indexes WHERE indexname='${idx}';" "1"
done

psql_db fresh >/dev/null <<SQL
INSERT INTO users (id, email, name, auth0_id) VALUES ('${UZ}', 'z@example.com', 'Z', 'auth0|z');
SQL
expect_error fresh "CHECK rejects a negative balance" "UPDATE users SET balance_usd_micros = -1 WHERE id='${UZ}';"
for t in signup_credit topup chat_fee widget_fee balance_conversion; do
  expect_ok fresh "transaction_type accepts '${t}' with tokens NULL" \
    "INSERT INTO token_transactions (user_id, transaction_type, tokens, amount_usd_micros, idempotency_key) VALUES ('${UZ}', '${t}', NULL, 1, 'k-${t}');"
done
expect_error fresh "CHECK rejects transaction_type='bonus'" \
  "INSERT INTO token_transactions (user_id, transaction_type, amount_usd_micros) VALUES ('${UZ}', 'bonus', 1);"
expect_error fresh "UNIQUE (transaction_type, idempotency_key): a second chat_fee for the same message id is refused" \
  "INSERT INTO token_transactions (user_id, transaction_type, amount_usd_micros, idempotency_key) VALUES ('${UZ}', 'chat_fee', -20000, 'k-chat_fee');"
expect_ok fresh "the same idempotency key under another transaction_type is allowed" \
  "INSERT INTO token_transactions (user_id, transaction_type, amount_usd_micros, idempotency_key) VALUES ('${UZ}', 'widget_fee', -20000, 'k-chat_fee');"
expect_ok fresh "a Checkout session id is accepted once" \
  "INSERT INTO token_transactions (user_id, transaction_type, amount_usd_micros, stripe_checkout_session_id) VALUES ('${UZ}', 'topup', 10000000, 'cs_test_1');"
expect_error fresh "UNIQUE stripe_checkout_session_id refuses a second credit for the same session" \
  "INSERT INTO token_transactions (user_id, transaction_type, amount_usd_micros, stripe_checkout_session_id) VALUES ('${UZ}', 'topup', 10000000, 'cs_test_1');"
expect_error fresh "CHECK rejects a zero per-key budget" \
  "INSERT INTO programmatic_api_keys (user_id, key_id, secret_hash, key_prefix, budget_usd_micros_period) VALUES ('${UZ}', 'k0', repeat('a',64), 'llm_live_x', 0);"

# ---------------------------------------------------------------------------
# 4. Backfill on the baseline with the R1 fixtures, then idempotency
# ---------------------------------------------------------------------------
new_db seeded
psql_file seeded "${BASE_INIT}"
psql_db seeded >/dev/null <<SQL
INSERT INTO users (id, email, name, auth0_id, token_balance, trial_tokens_remaining, subscription_status, user_kind) VALUES
  ('${UZ}', 'z@example.com', 'Zero',    'auth0|z', 0,     0,     'none',             'person'),
  ('${UT}', 't@example.com', 'Trial',   'auth0|t', 0,     10000, 'none',             'person'),
  ('${UR}', 'r@example.com', 'Rich',    'auth0|r', 20000, 0,     'active',           'person'),
  ('${UX}', 'x@example.com', 'Payer',   'x402|eip155:8453:0xabc', 317, 0, 'none',     'x402_payer'),
  ('${UP}', 'p@example.com', 'Debt',    'auth0|p', 0,     0,     'payment_required', 'person'),
  ('${UQ}', 'q@example.com', 'PayerDebt','x402|eip155:8453:0xdef', 0, 0, 'payment_required', 'x402_payer');
INSERT INTO token_transactions (user_id, transaction_type, tokens, description) VALUES
  ('${UR}', 'subscription_grant', 20064, 'grant'),
  ('${UR}', 'consumption', -64, 'one query');
INSERT INTO programmatic_api_keys (id, user_id, key_id, secret_hash, key_prefix, token_budget_period) VALUES
  ('${K1}', '${UR}', 'k1', repeat('a',64), 'llm_live_k1', 1000);
SQL
if psql_file seeded "${MIG020}" 2>"${WORKDIR}/up1"; then
  pass "seeded: 020 applied over the R1 fixtures"
else
  fail "seeded: 020 FAILED :: $(grep -m1 ERROR "${WORKDIR}/up1" || true)"
fi

bal() { psql_scalar seeded "SELECT balance_usd_micros || '|' || subscription_status FROM users WHERE id='$1';"; }
[ "$(bal "${UZ}")" = "5000000|none" ]             && pass "R1: 0 tokens -> \$5.00"                         || fail "R1: zero user is $(bal "${UZ}")"
[ "$(bal "${UT}")" = "5000000|none" ]             && pass "R1: 10,000-token trial (\$3.16) -> \$5.00"      || fail "R1: trial user is $(bal "${UT}")"
[ "$(bal "${UR}")" = "6320000|active" ]           && pass "R1: 20,000 tokens -> \$6.32, NOT lowered"       || fail "R1: rich user is $(bal "${UR}")"
[ "$(bal "${UX}")" = "100172|none" ]              && pass "R1: x402 payer converted (317 tokens = 100,172 micros), no top-up" || fail "R1: payer is $(bal "${UX}")"
[ "$(bal "${UP}")" = "5000000|none" ]             && pass "R1: payment_required at 0 -> \$5.00 and status cleared to 'none'" || fail "R1: debt user is $(bal "${UP}")"
[ "$(bal "${UQ}")" = "0|payment_required" ]       && pass "R1: an x402 payer in debt at 0 stays 0 and keeps payment_required" || fail "R1: payer in debt is $(bal "${UQ}")"
[ "$(bal "${DEMO}")" = "3160000|none" ]           && pass "R1: demo account converted, no top-up"          || fail "R1: demo is $(bal "${DEMO}")"

expect_eq seeded "R1: one balance_conversion row per user (8: 6 fixtures + the 2 seeded accounts)" \
  "SELECT count(*) FROM token_transactions WHERE transaction_type='balance_conversion';" \
  "$(psql_scalar seeded "SELECT count(*) FROM users;")"
expect_eq seeded "R1: signup_credit rows only for the zero, trial and debt users, for the difference" \
  "SELECT string_agg(u.email || '=' || t.amount_usd_micros, ',' ORDER BY u.email) FROM token_transactions t JOIN users u ON u.id=t.user_id WHERE t.transaction_type='signup_credit' AND u.id IN ('${UZ}','${UT}','${UR}','${UX}','${UP}','${UQ}','${DEMO}');" \
  "p@example.com=5000000,t@example.com=1840000,z@example.com=5000000"
expect_eq seeded "R6: every balance_conversion row has amount 0 (the converted rows already carry the money)" \
  "SELECT count(*) FROM token_transactions WHERE transaction_type='balance_conversion' AND amount_usd_micros IS DISTINCT FROM 0;" "0"
expect_eq seeded "R6: the conversion row keeps the token count and states the value" \
  "SELECT tokens || '|' || description FROM token_transactions WHERE user_id='${UT}' AND transaction_type='balance_conversion';" \
  "10000|Balance of 10000 tokens converted to \$3.16 (Issue #34)"
expect_eq seeded "R6: a sub-cent value is floored in the description (317 tokens = \$0.100172)" \
  "SELECT description FROM token_transactions WHERE user_id='${UX}' AND transaction_type='balance_conversion';" \
  "Balance of 317 tokens converted to \$0.10 (Issue #34)"
expect_eq seeded "ledger: every balance equals its converted tokens x 316 plus its 020 top-up" \
  "SELECT count(*) FROM users u WHERE u.balance_usd_micros <> (SELECT c.tokens::bigint * 316 FROM token_transactions c WHERE c.user_id=u.id AND c.transaction_type='balance_conversion') + COALESCE((SELECT sum(amount_usd_micros) FROM token_transactions t WHERE t.user_id=u.id AND t.transaction_type='signup_credit'),0);" "0"
expect_eq seeded "R6: summing the ledger never double-counts: UR's rows (grant 6,340,224, query -20,224, conversion 0) sum to its balance" \
  "SELECT (SELECT sum(amount_usd_micros) FROM token_transactions WHERE user_id='${UR}') || '|' || balance_usd_micros FROM users WHERE id='${UR}';" "6320000|6320000"
expect_eq seeded "ledger: old rows converted at 316 micros per token (20,064 -> 6,340,224; -64 -> -20,224)" \
  "SELECT string_agg(amount_usd_micros::text, ',' ORDER BY amount_usd_micros) FROM token_transactions WHERE user_id='${UR}' AND transaction_type IN ('subscription_grant','consumption');" \
  "-20224,6340224"
expect_eq seeded "api key: token_budget_period 1,000 -> budget_usd_micros_period 316,000" \
  "SELECT budget_usd_micros_period FROM programmatic_api_keys WHERE id='${K1}';" "316000"
expect_eq seeded "old token columns are left as they were" \
  "SELECT token_balance || '/' || trial_tokens_remaining FROM users WHERE id='${UT}';" "0/10000"

psql_db seeded >/dev/null <<SQL
CREATE TABLE _w AS
  SELECT 'users' AS t, id::text AS id, xmin::text AS x FROM users
  UNION ALL SELECT 'token_transactions', id::text, xmin::text FROM token_transactions
  UNION ALL SELECT 'programmatic_api_keys', id::text, xmin::text FROM programmatic_api_keys;
SQL
ROWS_BEFORE="$(psql_scalar seeded "SELECT count(*) FROM token_transactions;")"
if psql_file seeded "${MIG020}" 2>"${WORKDIR}/re1"; then
  pass "IDEMPOTENCY: 020 re-applied without error"
else
  fail "IDEMPOTENCY: re-apply ERRORED :: $(grep -m1 ERROR "${WORKDIR}/re1" || true)"
fi
rewritten=$(psql_scalar seeded "SELECT count(*) FROM _w w WHERE w.x <> COALESCE(CASE w.t
    WHEN 'users' THEN (SELECT xmin::text FROM users WHERE id::text = w.id)
    WHEN 'token_transactions' THEN (SELECT xmin::text FROM token_transactions WHERE id::text = w.id)
    WHEN 'programmatic_api_keys' THEN (SELECT xmin::text FROM programmatic_api_keys WHERE id::text = w.id)
  END, 'gone');")
[ "${rewritten}" = "0" ] && pass "IDEMPOTENCY: re-apply physically rewrote ZERO rows (xmin witnesses)" \
                         || fail "IDEMPOTENCY: re-apply rewrote ${rewritten} row(s)"
expect_eq seeded "IDEMPOTENCY: re-apply wrote no new ledger rows (nothing granted twice)" \
  "SELECT count(*) FROM token_transactions;" "${ROWS_BEFORE}"
psql_scalar seeded "DROP TABLE _w;" >/dev/null
dump_schema seeded "${WORKDIR}/schema.seeded"
compare "CONVERGENCE A==seeded: after re-apply the seeded DB still matches fresh init.sql" \
  "${WORKDIR}/schema.fresh" "${WORKDIR}/schema.seeded"

# ---------------------------------------------------------------------------
# 5. Rollback: refuses after dollar-only spend; otherwise restores the baseline
# ---------------------------------------------------------------------------
psql_scalar seeded "INSERT INTO token_transactions (user_id, transaction_type, amount_usd_micros, idempotency_key) VALUES ('${UT}', 'chat_fee', -20000, 'msg-1');" >/dev/null
dump_schema seeded "${WORKDIR}/schema.before_refusal"
if psql_file seeded "${MIG020_DOWN}" 2>"${WORKDIR}/dn0"; then
  fail "ROLLBACK GUARD: 020.down was ACCEPTED with a chat_fee row present"
else
  pass "ROLLBACK GUARD: 020.down refused with a chat_fee row present ($(grep -m1 -o 'refusing to roll back 020[^"]*' "${WORKDIR}/dn0" | head -c 90))"
fi
dump_schema seeded "${WORKDIR}/schema.after_refusal"
compare "ROLLBACK GUARD: the refused rollback changed nothing" \
  "${WORKDIR}/schema.before_refusal" "${WORKDIR}/schema.after_refusal"
psql_scalar seeded "DELETE FROM token_transactions WHERE transaction_type='chat_fee';" >/dev/null

if psql_file seeded "${MIG020_DOWN}" 2>"${WORKDIR}/dn1"; then
  pass "ROLLBACK: 020.down applied without error (only 020's own rows present)"
else
  fail "ROLLBACK ERRORED :: $(grep -m1 ERROR "${WORKDIR}/dn1" || true)"
fi
dump_schema seeded "${WORKDIR}/schema.down"
compare "ROLLBACK: schema after 020.down == baseline init.sql schema" \
  "${WORKDIR}/schema.base" "${WORKDIR}/schema.down"
expect_eq seeded "ROLLBACK: 020's balance_conversion and signup_credit rows are gone, older rows kept" \
  "SELECT count(*) FROM token_transactions;" "2"
expect_eq seeded "ROLLBACK: the old token balances are intact" \
  "SELECT string_agg(token_balance || '/' || trial_tokens_remaining, ',' ORDER BY email) FROM users WHERE id IN ('${UT}','${UR}','${UX}');" \
  "20000/0,0/10000,317/0"

if psql_file seeded "${MIG020}" 2>"${WORKDIR}/up2"; then
  pass "RE-APPLY after rollback: 020 applied"
else
  fail "RE-APPLY after rollback FAILED :: $(grep -m1 ERROR "${WORKDIR}/up2" || true)"
fi
[ "$(bal "${UT}")" = "5000000|none" ] && pass "RE-APPLY: the trial user is \$5.00 again" || fail "RE-APPLY: trial user is $(bal "${UT}")"
dump_schema seeded "${WORKDIR}/schema.reup"
compare "RE-APPLY after rollback: schema == fresh init.sql again" \
  "${WORKDIR}/schema.fresh" "${WORKDIR}/schema.reup"

echo
if [ "${FAILURES}" -eq 0 ]; then
  echo "=== ALL CHECKS PASSED — 020 validated: fresh, baseline+psql, baseline+compiled runner, pg_dump, data, shape, R1 backfill, idempotency, rollback ==="
  exit 0
fi
echo "=== ${FAILURES} CHECK(S) FAILED ==="
exit 1
