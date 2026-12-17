#!/usr/bin/env bash
#
# validate-migration-024.sh — Docker validation for migration 024 (RETENTION_FIX: chat_sessions.channel_id
# and widget_id ON DELETE CASCADE, R1 + R2). Adapted from validate-migration-023.sh.
#
# ##############################################################################
# # THIS SCRIPT NEVER TOUCHES A REAL DATABASE.                                 #
# #                                                                            #
# # It only ever talks to a DISPOSABLE postgres:15 container named             #
# # `migtest024`, which it creates and destroys itself. It reads no DB env      #
# # vars from the caller, opens no connection to the cluster, and runs no       #
# # kubectl. Migration 024 is applied to production ONLY by the api-service     #
# # init container, at the operator's deploy gate.                              #
# ##############################################################################
#
# What it proves (RETENTION_FIX.md R4):
#   0. The baseline init.sql (BASE_REF, default origin/main) is the previous release: it has 023
#      and chat_sessions.channel_id and widget_id are still ON DELETE SET NULL.
#   1. Convergence: A fresh working-tree init.sql == B baseline init.sql + 024 (psql) ==
#      R baseline init.sql + 001–023 recorded + the COMPILED runner; a second runner pass is a no-op.
#      Also a pg_dump --schema-only of A and B, normalised.
#   2. Shape: the channel_id and widget_id FKs are ON UPDATE CASCADE ON DELETE CASCADE.
#   3. The defect and the fix, in every order: a user, a channel, a channel chat session
#      (widget_id NULL) with one message, plus a widget chat on the same channel and a second
#      channel's session that must survive. BEFORE 024 deleting the channel fails with
#      chat_session_context_check (the production error); AFTER 024 it succeeds and the channel's
#      sessions and messages are gone, the other channel's are not.
#      R2 the same way for a channel-less widget W2 with a widget-only session: BEFORE 024 deleting
#      W2 fails the same CHECK; AFTER 024 it succeeds, W2's session and message are gone and no
#      other row is touched.
#   4. Idempotency: 024 re-applied errors on nothing and rewrites zero rows (xmin witnesses).
#   5. Rollback: 024.down restores SET NULL on both (schema == baseline), both deletes fail again
#      with the same CHECK, 024 re-applies and both deletes succeed.
#
# Usage:
#   npm run build                                  # emits dist/database/migrate.js
#   bash scripts/validate-migration-024.sh

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MIG024="${REPO_ROOT}/database/migrations/024_chat_sessions_cascade.sql"
MIG024_DOWN="${REPO_ROOT}/database/migrations/024_chat_sessions_cascade.down.sql"
INIT_CURRENT="${REPO_ROOT}/database/init.sql"
RUNNER_JS="${REPO_ROOT}/dist/database/migrate.js"
BASE_REF="${BASE_REF:-origin/main}"

CONTAINER="migtest024"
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

TABLES="'chat_sessions','chat_messages'"

# Columns, constraints and indexes of every table 024 touches, as sorted text.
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
for f in "${MIG024}" "${MIG024_DOWN}" "${INIT_CURRENT}"; do
  [ -f "${f}" ] || die "missing ${f}"
done
command -v docker >/dev/null 2>&1 || die "docker is required"
docker ps >/dev/null 2>&1 || die "docker daemon is not running (open -a Docker)"
[ -f "${RUNNER_JS}" ] || die "missing ${RUNNER_JS} — run 'npm run build' first"

BASE_INIT="${WORKDIR}/init.base.sql"
git -C "${REPO_ROOT}" show "${BASE_REF}:database/init.sql" > "${BASE_INIT}" 2>/dev/null \
  || die "cannot read ${BASE_REF}:database/init.sql — order B would be meaningless. Refusing to run."
grep -q "eval_runs_trials_check" "${BASE_INIT}" \
  || die "baseline is the WRONG ERA — it lacks 023 (eval_runs_trials_check). Refusing to run."
grep -q "channel_id UUID REFERENCES channels(id) ON UPDATE CASCADE ON DELETE SET NULL" "${BASE_INIT}" \
  || die "baseline is CONTAMINATED — ${BASE_REF}:init.sql no longer has channel_id ON DELETE SET NULL (a FALSE PASS). Refusing to run."
grep -q "widget_id UUID REFERENCES widgets(id) ON UPDATE CASCADE ON DELETE SET NULL" "${BASE_INIT}" \
  || die "baseline is CONTAMINATED — ${BASE_REF}:init.sql no longer has widget_id ON DELETE SET NULL (a FALSE PASS). Refusing to run."
pass "baseline ${BASE_REF}:database/init.sql is the previous release (HAS 023, channel_id and widget_id still SET NULL)"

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
# 2. Convergence: A (fresh) == B (baseline + 024) == R (baseline + compiled runner)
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
psql_file upgraded "${MIG024}"
dump_schema upgraded "${WORKDIR}/schema.upgraded"
pass "ORDER B (baseline init.sql + 024): applied"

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
# The production path: the live database has 001–023 recorded in schema_migrations, so the init
# container's runner applies only 024. Record them the same way here. (Replaying EVERY migration
# over a fresh init.sql fails since 020, independent of 023; see validate-migration-021.sh.)
psql_scalar runner "CREATE TABLE IF NOT EXISTS schema_migrations (version VARCHAR(20) PRIMARY KEY, name VARCHAR(255) NOT NULL, applied_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP);" >/dev/null
for f in "${REPO_ROOT}"/database/migrations/[0-9][0-9][0-9]_*.sql; do
  base="$(basename "${f}" .sql)"
  case "${base}" in *.down) continue ;; esac
  version="${base%%_*}"
  [ "${version}" \< "024" ] || continue
  psql_scalar runner "INSERT INTO schema_migrations (version, name) VALUES ('${version}', '${base#*_}') ON CONFLICT DO NOTHING;" >/dev/null
done
[ "$(psql_scalar runner "SELECT count(*) FROM schema_migrations WHERE version < '024';")" -ge 23 ] \
  && pass "ORDER R: 001–023 recorded as applied (the production database's state)" \
  || fail "ORDER R: could not record 001–023"
if run_runner runner > "${WORKDIR}/runner1.log" 2>&1; then
  pass "ORDER R (baseline init.sql + 001–023 recorded + compiled runner): the pending migration applied"
else
  fail "ORDER R: compiled runner FAILED"; tail -40 "${WORKDIR}/runner1.log"
fi
[ "$(psql_scalar runner "SELECT string_agg(version, ',' ORDER BY version) FROM schema_migrations WHERE version >= '024';")" = "024" ] \
  && pass "ORDER R: the runner applied exactly 024" \
  || fail "ORDER R: the runner applied something other than exactly 024" 
grep -q "024" "${WORKDIR}/runner1.log" \
  && pass "ORDER R: runner log lists 024 as applied" \
  || fail "ORDER R: runner log does not mention 024"
[ "$(psql_scalar runner "SELECT count(*) FROM schema_migrations WHERE version='024';")" = "1" ] \
  && pass "ORDER R: schema_migrations records 024" \
  || fail "ORDER R: schema_migrations has no 024 row"
dump_schema runner "${WORKDIR}/schema.runner"
psql_scalar runner "COPY (SELECT version, name, applied_at FROM schema_migrations ORDER BY version) TO STDOUT;" > "${WORKDIR}/sm1"
if run_runner runner > "${WORKDIR}/runner2.log" 2>&1 && grep -q "up to date" "${WORKDIR}/runner2.log"; then
  pass "ORDER R: second runner pass reports 'up to date'"
else
  fail "ORDER R: second runner pass did not report up to date"; tail -20 "${WORKDIR}/runner2.log"
fi
psql_scalar runner "COPY (SELECT version, name, applied_at FROM schema_migrations ORDER BY version) TO STDOUT;" > "${WORKDIR}/sm2"
compare "ORDER R: schema_migrations unchanged by the second pass" "${WORKDIR}/sm1" "${WORKDIR}/sm2"

compare "CONVERGENCE A==B: fresh init.sql and (baseline init.sql + 024) are schema-identical" \
  "${WORKDIR}/schema.fresh" "${WORKDIR}/schema.upgraded"
compare "CONVERGENCE A==R: fresh init.sql and (baseline init.sql + compiled runner) are schema-identical" \
  "${WORKDIR}/schema.fresh" "${WORKDIR}/schema.runner"
if diff -q "${WORKDIR}/schema.base" "${WORKDIR}/schema.fresh" >/dev/null; then
  fail "HARNESS: fresh schema is identical to the bare baseline — the dump cannot see 024"
else
  pass "HARNESS: the dump distinguishes the baseline from A ($(diff "${WORKDIR}/schema.base" "${WORKDIR}/schema.fresh" | grep -c '^>') new lines)"
fi

# Whole-database pg_dump --schema-only, comments included. pg_dump's per-dump random
# \restrict / \unrestrict tokens (newer pg_dump) are dropped before comparing.
pgdump() { docker exec "${CONTAINER}" pg_dump -U postgres --schema-only --no-owner "$1" \
  | grep -v '^--' | grep -v '^SET \|^SELECT pg_catalog' | grep -v '^\\\(un\)\{0,1\}restrict ' | sed '/^$/d'; }
pgdump fresh > "${WORKDIR}/dump.fresh"
pgdump upgraded > "${WORKDIR}/dump.upgraded"
# 024 drops and re-adds the FK under the same name; pg_dump orders constraints by name, so the
# dumps match textually.
compare "PG_DUMP A==B: pg_dump --schema-only of fresh and (baseline + 024) is identical" \
  "${WORKDIR}/dump.fresh" "${WORKDIR}/dump.upgraded"


# ---------------------------------------------------------------------------
# 3. Shape
# ---------------------------------------------------------------------------
fkdef() { psql_scalar "$1" "SELECT string_agg(c.conname || ' ' || pg_get_constraintdef(c.oid), '; ') FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1] WHERE c.contype='f' AND c.conrelid='public.chat_sessions'::regclass AND a.attname='$2';"; }
CASCADE_DEF="chat_sessions_channel_id_fkey FOREIGN KEY (channel_id) REFERENCES channels(id) ON UPDATE CASCADE ON DELETE CASCADE"
SETNULL_DEF="chat_sessions_channel_id_fkey FOREIGN KEY (channel_id) REFERENCES channels(id) ON UPDATE CASCADE ON DELETE SET NULL"
WIDGET_CASCADE_DEF="chat_sessions_widget_id_fkey FOREIGN KEY (widget_id) REFERENCES widgets(id) ON UPDATE CASCADE ON DELETE CASCADE"
WIDGET_SETNULL_DEF="chat_sessions_widget_id_fkey FOREIGN KEY (widget_id) REFERENCES widgets(id) ON UPDATE CASCADE ON DELETE SET NULL"
for db in base fresh upgraded runner; do
  want="${CASCADE_DEF}"; [ "${db}" = base ] && want="${SETNULL_DEF}"
  got="$(fkdef "${db}" channel_id)"
  [ "${got}" = "${want}" ] && pass "SHAPE ${db}: ${got}" || fail "SHAPE ${db}: expected '${want}', got '${got}'"
  want="${WIDGET_CASCADE_DEF}"; [ "${db}" = base ] && want="${WIDGET_SETNULL_DEF}"
  got="$(fkdef "${db}" widget_id)"
  [ "${got}" = "${want}" ] && pass "SHAPE ${db}: ${got}" || fail "SHAPE ${db}: expected '${want}', got '${got}'"
done

# ---------------------------------------------------------------------------
# 4. The defect and the fix (the production error, reproduced on the real constraint)
# ---------------------------------------------------------------------------
U1='11111111-1111-1111-1111-111111111111'
CH1='c0000000-0000-0000-0000-0000000000c1'   # the channel being deleted (a payer collection)
CH2='c0000000-0000-0000-0000-0000000000c2'   # another channel of the same user: must survive
W1='b0000000-0000-0000-0000-0000000000b1'    # a widget on CH1
S1='d0000000-0000-0000-0000-0000000000d1'    # channel chat on CH1, widget_id NULL (the failing row)
S2='d0000000-0000-0000-0000-0000000000d2'    # widget chat on CH1 (channel_id and widget_id set)
S3='d0000000-0000-0000-0000-0000000000d3'    # channel chat on CH2
W2='b0000000-0000-0000-0000-0000000000b2'    # a channel-less widget (R2)
S4='d0000000-0000-0000-0000-0000000000d4'    # widget chat on W2, channel_id NULL (the R2 failing row)
seed() {
  local db="$1"
  psql_scalar "${db}" "INSERT INTO users (id, email, name, auth0_id) VALUES ('${U1}', 'payer@example.invalid', 'Payer', 'auth0|payer');" >/dev/null
  psql_scalar "${db}" "INSERT INTO channels (id, name, user_id) VALUES ('${CH1}', 'Payer collection', '${U1}'), ('${CH2}', 'Other collection', '${U1}');" >/dev/null
  psql_scalar "${db}" "INSERT INTO widgets (id, name, channel_id) VALUES ('${W1}', 'Widget on CH1', '${CH1}'), ('${W2}', 'Channel-less widget', NULL);" >/dev/null
  psql_scalar "${db}" "INSERT INTO chat_sessions (id, user_id, channel_id, widget_id, title) VALUES ('${S1}', '${U1}', '${CH1}', NULL, 'Channel chat'), ('${S2}', '${U1}', '${CH1}', '${W1}', 'Widget chat'), ('${S3}', '${U1}', '${CH2}', NULL, 'Other chat'), ('${S4}', '${U1}', NULL, '${W2}', 'Channel-less widget chat');" >/dev/null
  psql_scalar "${db}" "INSERT INTO chat_messages (chat_session_id, author_role, content) VALUES ('${S1}', 'user', 'hello'), ('${S2}', 'user', 'hi'), ('${S3}', 'user', 'other'), ('${S4}', 'user', 'widget');" >/dev/null
}
DELETE_CH1="DELETE FROM channels WHERE id='${CH1}';"
DELETE_W2="DELETE FROM widgets WHERE id='${W2}';"
COUNTS_SQL="SELECT (SELECT count(*) FROM channels) || '/' || (SELECT count(*) FROM widgets) || '/' || (SELECT count(*) FROM chat_sessions) || '/' || (SELECT count(*) FROM chat_messages);"
# PASS only if the delete is refused by chat_session_context_check (the production error), and
# the channel and its rows are all still there.
expect_check_failure() {
  local db="$1" label="$2" sql="${3:-${DELETE_CH1}}" what="${4:-channel}" before
  before="$(psql_scalar "${db}" "${COUNTS_SQL}")"
  if psql_scalar "${db}" "${sql}" >/dev/null 2>"${WORKDIR}/err"; then
    fail "${label} :: the ${what} delete was ACCEPTED"
  elif grep -q 'new row for relation "chat_sessions" violates check constraint "chat_session_context_check"' "${WORKDIR}/err"; then
    pass "${label} (new row for relation \"chat_sessions\" violates check constraint \"chat_session_context_check\")"
  else
    fail "${label} :: refused, but not by chat_session_context_check: $(grep -m1 -o 'ERROR:.*' "${WORKDIR}/err" | head -c 200)"
  fi
  [ "$(psql_scalar "${db}" "${COUNTS_SQL}")" = "${before}" ] \
    && pass "${label}: nothing deleted (channels/widgets/sessions/messages ${before})" || fail "${label}: rows changed by a refused delete"
}
# PASS if the delete succeeds and takes exactly CH1's sessions and messages with it.
expect_cascade() {
  local db="$1" label="$2"
  if psql_scalar "${db}" "${DELETE_CH1}" >/dev/null 2>"${WORKDIR}/err"; then pass "${label}: the channel delete succeeds"
  else fail "${label}: the channel delete FAILED :: $(grep -m1 -o 'ERROR:.*' "${WORKDIR}/err" | head -c 200)"; return; fi
  [ "$(psql_scalar "${db}" "SELECT count(*) FROM chat_sessions WHERE id IN ('${S1}','${S2}');")" = "0" ] \
    && pass "${label}: 0 chat_sessions left for the channel" || fail "${label}: the channel's sessions survived"
  [ "$(psql_scalar "${db}" "SELECT count(*) FROM chat_messages WHERE chat_session_id IN ('${S1}','${S2}');")" = "0" ] \
    && pass "${label}: 0 chat_messages left for the channel" || fail "${label}: the channel's messages survived"
  [ "$(psql_scalar "${db}" "SELECT count(*) FROM widgets WHERE id='${W1}';")" = "0" ] \
    && pass "${label}: the channel's widget went with it" || fail "${label}: the channel's widget survived"
  [ "$(psql_scalar "${db}" "SELECT (SELECT count(*) FROM channels WHERE id='${CH2}') || '/' || (SELECT count(*) FROM chat_sessions WHERE id='${S3}') || '/' || (SELECT count(*) FROM chat_messages WHERE chat_session_id='${S3}');")" = "1/1/1" ] \
    && pass "${label}: the other channel, its session and message are untouched" || fail "${label}: the delete reached another channel's rows"
  [ "$(psql_scalar "${db}" "SELECT (SELECT count(*) FROM widgets WHERE id='${W2}') || '/' || (SELECT count(*) FROM chat_sessions WHERE id='${S4}') || '/' || (SELECT count(*) FROM chat_messages WHERE chat_session_id='${S4}');")" = "1/1/1" ] \
    && pass "${label}: the channel-less widget, its session and message are untouched" || fail "${label}: the channel delete reached the channel-less widget's rows"
}
# R2: PASS if deleting the channel-less widget W2 succeeds and takes exactly W2's session and
# message; run after expect_cascade, so CH2 / S3 are the only other chat rows left.
expect_widget_cascade() {
  local db="$1" label="$2"
  if psql_scalar "${db}" "${DELETE_W2}" >/dev/null 2>"${WORKDIR}/err"; then pass "${label}: the widget delete succeeds"
  else fail "${label}: the widget delete FAILED :: $(grep -m1 -o 'ERROR:.*' "${WORKDIR}/err" | head -c 200)"; return; fi
  [ "$(psql_scalar "${db}" "SELECT (SELECT count(*) FROM chat_sessions WHERE id='${S4}') || '/' || (SELECT count(*) FROM chat_messages WHERE chat_session_id='${S4}');")" = "0/0" ] \
    && pass "${label}: 0 chat_sessions / 0 chat_messages left for the widget" || fail "${label}: the widget's session or message survived"
  [ "$(psql_scalar "${db}" "SELECT (SELECT count(*) FROM channels WHERE id='${CH2}') || '/' || (SELECT count(*) FROM chat_sessions WHERE id='${S3}') || '/' || (SELECT count(*) FROM chat_messages WHERE chat_session_id='${S3}');")" = "1/1/1" ] \
    && pass "${label}: the other channel's rows are untouched by the widget delete" || fail "${label}: the widget delete reached another channel's rows"
}
W2_REFUSED='the channel-less widget delete is refused'


# Order A: fresh init.sql has the cascade from the start.
new_db fixfresh
psql_file fixfresh "${INIT_CURRENT}"
seed fixfresh
expect_cascade fixfresh "ORDER A (fresh init.sql)"
expect_widget_cascade fixfresh "ORDER A (fresh init.sql), R2"

# Order B: baseline init.sql fails as production does, then 024 by psql fixes it.
new_db seeded
psql_file seeded "${BASE_INIT}"
seed seeded
expect_check_failure seeded "ORDER B BEFORE 024: the channel delete is refused"
expect_check_failure seeded "ORDER B BEFORE 024: ${W2_REFUSED}" "${DELETE_W2}" widget
if psql_file seeded "${MIG024}" 2>"${WORKDIR}/up1"; then pass "ORDER B: 024 applies over a database with sessions and messages"
else fail "ORDER B: 024 failed :: $(head -c 300 "${WORKDIR}/up1")"; fi

# Idempotency, on the seeded database before the delete.
XMIN_SQL="COPY (SELECT 's', id::text, xmin::text FROM chat_sessions UNION ALL SELECT 'm', id::text, xmin::text FROM chat_messages ORDER BY 1, 2) TO STDOUT;"
psql_scalar seeded "${XMIN_SQL}" > "${WORKDIR}/xmin1"
if psql_file seeded "${MIG024}" 2>"${WORKDIR}/re1"; then pass "IDEMPOTENT: 024 re-applies without error"
else fail "IDEMPOTENT: re-applying 024 failed :: $(head -c 300 "${WORKDIR}/re1")"; fi
psql_scalar seeded "${XMIN_SQL}" > "${WORKDIR}/xmin2"
compare "IDEMPOTENT: re-applying 024 rewrites zero rows (xmin unchanged)" "${WORKDIR}/xmin1" "${WORKDIR}/xmin2"
OID_SQL="COPY (SELECT conname, oid::text FROM pg_constraint WHERE conname IN ('chat_sessions_channel_id_fkey','chat_sessions_widget_id_fkey') ORDER BY 1) TO STDOUT;"
psql_scalar seeded "${OID_SQL}" > "${WORKDIR}/oid1"
psql_file seeded "${MIG024}"
psql_scalar seeded "${OID_SQL}" > "${WORKDIR}/oid2"
[ "$(wc -l < "${WORKDIR}/oid1" | tr -d ' ')" = "2" ] && pass "IDEMPOTENT: both FKs found by name" || fail "IDEMPOTENT: expected 2 FK oids, got $(cat "${WORKDIR}/oid1")"
compare "IDEMPOTENT: a third 024 leaves both constraints alone (same oids, no drop/re-add)" "${WORKDIR}/oid1" "${WORKDIR}/oid2"

# Rollback: SET NULL back, the production failure returns, 024 again fixes it.
if psql_file seeded "${MIG024_DOWN}" 2>"${WORKDIR}/down1"; then pass "ROLLBACK: 024.down applies"
else fail "ROLLBACK: 024.down failed :: $(head -c 300 "${WORKDIR}/down1")"; fi
dump_schema seeded "${WORKDIR}/schema.down"
compare "ROLLBACK: schema == the baseline (channel_id and widget_id SET NULL again)" "${WORKDIR}/schema.base" "${WORKDIR}/schema.down"
pgdump base > "${WORKDIR}/dump.base"
pgdump seeded > "${WORKDIR}/dump.down"
compare "ROLLBACK: pg_dump --schema-only == the baseline" "${WORKDIR}/dump.base" "${WORKDIR}/dump.down"
if psql_file seeded "${MIG024_DOWN}" 2>"${WORKDIR}/down2"; then pass "ROLLBACK: 024.down re-applies without error (idempotent)"
else fail "ROLLBACK: 024.down second run failed :: $(head -c 300 "${WORKDIR}/down2")"; fi
expect_check_failure seeded "ROLLBACK: the channel delete is refused again"
expect_check_failure seeded "ROLLBACK: ${W2_REFUSED} again" "${DELETE_W2}" widget
if psql_file seeded "${MIG024}" 2>"${WORKDIR}/reup"; then pass "RE-APPLY: 024 applies again after rollback"
else fail "RE-APPLY: 024 failed after rollback :: $(head -c 300 "${WORKDIR}/reup")"; fi
dump_schema seeded "${WORKDIR}/schema.reup"
compare "RE-APPLY after rollback: schema == fresh init.sql again" "${WORKDIR}/schema.fresh" "${WORKDIR}/schema.reup"
expect_cascade seeded "ORDER B AFTER 024"
expect_widget_cascade seeded "ORDER B AFTER 024, R2"

# Order R: the production path. Baseline + 001–023 recorded + the fixture; the delete fails;
# the compiled runner applies 024; the delete succeeds.
new_db fixrunner
psql_file fixrunner "${BASE_INIT}"
psql_scalar fixrunner "CREATE TABLE IF NOT EXISTS schema_migrations (version VARCHAR(20) PRIMARY KEY, name VARCHAR(255) NOT NULL, applied_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP);" >/dev/null
psql_scalar runner "COPY (SELECT version, name FROM schema_migrations WHERE version < '024' ORDER BY version) TO STDOUT;" \
  | psql_scalar fixrunner "COPY schema_migrations (version, name) FROM STDIN;" >/dev/null
seed fixrunner
expect_check_failure fixrunner "ORDER R BEFORE the runner: the channel delete is refused"
expect_check_failure fixrunner "ORDER R BEFORE the runner: ${W2_REFUSED}" "${DELETE_W2}" widget
if run_runner fixrunner > "${WORKDIR}/runner3.log" 2>&1; then pass "ORDER R: the compiled runner applies 024 over the seeded database"
else fail "ORDER R: compiled runner FAILED on the seeded database"; tail -40 "${WORKDIR}/runner3.log"; fi
expect_cascade fixrunner "ORDER R AFTER the runner"
expect_widget_cascade fixrunner "ORDER R AFTER the runner, R2"

echo
if [ "${FAILURES}" -eq 0 ]; then
  echo "=== ALL CHECKS PASSED — 024 validated: fresh, baseline+psql, baseline+compiled runner, pg_dump, shape, the CHECK failure before and the cascade after in every order (channel and widget), idempotency, rollback ==="
  exit 0
fi
echo "=== ${FAILURES} CHECK(S) FAILED ==="
exit 1
