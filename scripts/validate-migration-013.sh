#!/usr/bin/env bash
#
# validate-migration-013.sh — Docker validation for migration 013 (Phase 23 / KC-2).
#
# ############################################################################
# # THIS SCRIPT NEVER TOUCHES A REAL DATABASE.                               #
# #                                                                          #
# # It only ever talks to a DISPOSABLE postgres:15 container named `migtest`, #
# # which it creates and destroys itself. It reads no DB env vars, opens no   #
# # connection to the cluster, and runs no kubectl. Migration 013 is applied  #
# # to production ONLY by the api-service init container, at the operator's   #
# # deploy gate. Do not add a "convenience" flag to point this at a real DB.  #
# ############################################################################
#
# What it proves:
#   1. Order A (fresh install from init.sql) and Order B (prior-release init.sql
#      + migration 013) converge on a byte-identical `channels` schema.
#   2. The prior-release init.sql snapshot used for Order B genuinely PREDATES this
#      plan's edits — otherwise Order B silently degenerates into a second copy of
#      Order A and the convergence diff passes for the wrong reason (a FALSE PASS).
#   3. The seeded backfill lands on every branch of the D-04 rule, including the
#      empty-string-slug trap, the SQL/TS normalizeId parity, and the split guard.
#   4. The migration is re-runnable (second apply = no-op) and rollback-able.
#
# Usage: bash scripts/validate-migration-013.sh

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MIGRATION="${REPO_ROOT}/database/migrations/013_channel_context_identity.sql"
MIGRATION_DOWN="${REPO_ROOT}/database/migrations/013_channel_context_identity.down.sql"
INIT_CURRENT="${REPO_ROOT}/database/init.sql"
PRIOR_SNAPSHOT="/tmp/init.sql.prior-release"

CONTAINER="migtest"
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

# Pipe SQL from stdin into a database in the disposable container.
psql_db() {
  docker exec -i "${CONTAINER}" psql -U postgres -d "$1" -v ON_ERROR_STOP=1 -q
}
# Run SQL from a file.
psql_file() {
  psql_db "$1" < "$2" >/dev/null
}
# Run a scalar query, echo the single value.
psql_scalar() {
  docker exec -i "${CONTAINER}" psql -U postgres -d "$1" -v ON_ERROR_STOP=1 -tA -c "$2"
}
# Run an assertion DO-block; PASS/FAIL on whether it raises.
assert_sql() {
  local db="$1" label="$2" body="$3"
  if echo "DO \$\$ BEGIN ${body} END \$\$;" | psql_db "${db}" >/dev/null 2>"${WORKDIR}/err"; then
    pass "${label}"
  else
    fail "${label} :: $(grep -m1 -E 'ERROR|EXCEPTION' "${WORKDIR}/err" || cat "${WORKDIR}/err")"
  fi
}

# ---------------------------------------------------------------------------
# 0. Preconditions
# ---------------------------------------------------------------------------
[ -f "${MIGRATION}" ]      || die "missing ${MIGRATION}"
[ -f "${MIGRATION_DOWN}" ] || die "missing ${MIGRATION_DOWN}"
[ -f "${INIT_CURRENT}" ]   || die "missing ${INIT_CURRENT}"
command -v docker >/dev/null 2>&1 || die "docker is required"

# ---------------------------------------------------------------------------
# 1. Resolve the PRIOR-RELEASE init.sql — and fail loudly if we cannot.
#
#    Order B is only a real test if it loads an init.sql WITHOUT this plan's edits.
#    We deliberately do NOT use `git show HEAD:database/init.sql`: once the migration
#    commit lands, HEAD already contains the new ALTERs, Order B becomes a second copy
#    of Order A, and the convergence diff passes FOR THE WRONG REASON — a false PASS.
#
#    Resolution order, first hit wins. Never fall back to the working-tree init.sql.
# ---------------------------------------------------------------------------
PRIOR_INIT="${WORKDIR}/init.prior.sql"
PRIOR_SOURCE=""

if [ -f "${PRIOR_SNAPSHOT}" ]; then
  cp "${PRIOR_SNAPSHOT}" "${PRIOR_INIT}"
  PRIOR_SOURCE="${PRIOR_SNAPSHOT} (pre-edit snapshot)"
elif git -C "${REPO_ROOT}" show origin/main:database/init.sql > "${PRIOR_INIT}" 2>/dev/null; then
  PRIOR_SOURCE="origin/main:database/init.sql (released baseline)"
else
  die "cannot resolve a prior-release init.sql (no ${PRIOR_SNAPSHOT}, no origin/main). \
Order B would be meaningless. Refusing to run."
fi
echo "prior-release init.sql  <- ${PRIOR_SOURCE}"

# THE assertion that makes a false PASS impossible: the snapshot must NOT already
# contain this plan's DDL.
if grep -q "ADD COLUMN IF NOT EXISTS context_id" "${PRIOR_INIT}"; then
  die "prior-release snapshot is CONTAMINATED — it already contains the context_id ALTER. \
Order B would silently be a second Order A. Refusing to run."
fi
pass "prior-release snapshot predates this plan's edits (no context_id ALTER present)"

# ---------------------------------------------------------------------------
# 2. Disposable Postgres
# ---------------------------------------------------------------------------
docker rm -f "${CONTAINER}" >/dev/null 2>&1 || true
docker run -d --rm --name "${CONTAINER}" \
  -e POSTGRES_PASSWORD=test -e POSTGRES_DB=ragwidget \
  -p 55432:5432 postgres:15 >/dev/null

echo -n "waiting for postgres"
for _ in $(seq 1 60); do
  if docker exec "${CONTAINER}" pg_isready -U postgres >/dev/null 2>&1; then break; fi
  echo -n "."
  sleep 1
done
echo
docker exec "${CONTAINER}" pg_isready -U postgres >/dev/null 2>&1 || die "postgres never became ready"

# ---------------------------------------------------------------------------
# 3. ORDER A — fresh install from the CURRENT init.sql.
# ---------------------------------------------------------------------------
psql_scalar postgres "CREATE DATABASE fresh;" >/dev/null
psql_file fresh "${INIT_CURRENT}"
psql_scalar fresh "COPY (
  SELECT column_name || '|' || data_type || '|' || COALESCE(character_maximum_length::text,'-') || '|' || is_nullable
  FROM information_schema.columns
  WHERE table_name = 'channels' ORDER BY column_name
) TO STDOUT;" > "${WORKDIR}/schema.fresh"
pass "ORDER A: fresh init.sql loaded ($(wc -l < "${WORKDIR}/schema.fresh" | tr -d ' ') channels columns)"

# ---------------------------------------------------------------------------
# 4. ORDER B — prior-release init.sql, then migration 013.
# ---------------------------------------------------------------------------
psql_scalar postgres "CREATE DATABASE upgraded;" >/dev/null
psql_file upgraded "${PRIOR_INIT}"
psql_file upgraded "${MIGRATION}"
psql_scalar upgraded "COPY (
  SELECT column_name || '|' || data_type || '|' || COALESCE(character_maximum_length::text,'-') || '|' || is_nullable
  FROM information_schema.columns
  WHERE table_name = 'channels' ORDER BY column_name
) TO STDOUT;" > "${WORKDIR}/schema.upgraded"
pass "ORDER B: prior-release init.sql + 013 applied ($(wc -l < "${WORKDIR}/schema.upgraded" | tr -d ' ') channels columns)"

# ---------------------------------------------------------------------------
# 5. Convergence
# ---------------------------------------------------------------------------
if diff -u "${WORKDIR}/schema.fresh" "${WORKDIR}/schema.upgraded" > "${WORKDIR}/schema.diff"; then
  pass "CONVERGENCE: fresh-init and init+013 channels schemas are identical"
else
  fail "CONVERGENCE: channels schema differs between orders"
  cat "${WORKDIR}/schema.diff"
fi
# Belt and braces: both orders actually HAVE the new columns (a diff of two
# equally-broken schemas would otherwise be empty).
for db in fresh upgraded; do
  n=$(psql_scalar "${db}" "SELECT count(*) FROM information_schema.columns
      WHERE table_name='channels' AND column_name IN ('context_id','qdrant_collection_name');")
  [ "${n}" = "2" ] && pass "${db}: both new channels columns present" \
                   || fail "${db}: expected 2 new channels columns, found ${n}"
done

# ---------------------------------------------------------------------------
# 6. SEEDED BACKFILL — prior-release init.sql, seed every branch, then apply 013.
# ---------------------------------------------------------------------------
psql_scalar postgres "CREATE DATABASE seeded;" >/dev/null
psql_file seeded "${PRIOR_INIT}"

U='11111111-1111-1111-1111-111111111111'

psql_db seeded >/dev/null <<SQL
-- One tenant.
INSERT INTO users (id, email, name, auth0_id)
VALUES ('${U}', 'val@example.com', 'Validator', 'auth0|validator');

-- Folders covering every slug shape the D-04 rule must discriminate.
INSERT INTO folders (id, user_id, name, slug) VALUES
  ('f0000000-0000-0000-0000-00000000000a', '${U}', 'Claude',    'claude'),     -- normal slug
  ('f0000000-0000-0000-0000-00000000000c', '${U}', 'EmptySlug', ''),           -- EMPTY STRING: the NULLIF trap
  ('f0000000-0000-0000-0000-00000000000d', '${U}', 'NullSlug',  NULL),         -- NULL slug
  ('f0000000-0000-0000-0000-00000000000e', '${U}', 'MyBot',     'my_bot_v2');  -- '_' : normalizeId parity

INSERT INTO channels (id, name, user_id, folder_id) VALUES
  ('c0000000-0000-0000-0000-0000000000a1', 'A foldered',   '${U}', 'f0000000-0000-0000-0000-00000000000a'),
  ('c0000000-0000-0000-0000-0000000000b1', 'B folderless', '${U}', NULL),
  ('c0000000-0000-0000-0000-0000000000c1', 'C empty slug', '${U}', 'f0000000-0000-0000-0000-00000000000c'),
  ('c0000000-0000-0000-0000-0000000000d1', 'D null slug',  '${U}', 'f0000000-0000-0000-0000-00000000000d'),
  ('c0000000-0000-0000-0000-0000000000e1', 'E underscore', '${U}', 'f0000000-0000-0000-0000-00000000000e'),
  ('c0000000-0000-0000-0000-0000000000f1', 'F preset',     '${U}', NULL);

-- Channel F models the SPLIT-GUARD hazard: a row that already carries a context_id
-- but whose collection name is still NULL. That state is reachable in reality (an
-- interrupted apply, or a Plan-02 write that set the identity before this migration
-- ran), so the seed constructs it directly. Only context_id is added here;
-- qdrant_collection_name is deliberately left absent so 013's DDL introduces it as
-- NULL for every row. A single-guarded backfill would leave F's name NULL FOREVER.
-- (NB: this heredoc is UNQUOTED so \${U} expands — never put backticks inside it.)
ALTER TABLE channels ADD COLUMN IF NOT EXISTS context_id VARCHAR(255);
UPDATE channels SET context_id = 'preset' WHERE id = 'c0000000-0000-0000-0000-0000000000f1';

-- Widgets: W1 stale (must be repaired), W2 already correct (must NOT be written),
-- W3 STANDALONE with a demo-account name (the adopted-demo shield — must NOT be written).
INSERT INTO widgets (id, name, channel_id, user_id, qdrant_collection_name) VALUES
  ('40000000-0000-0000-0000-000000000001', 'W1 stale',      'c0000000-0000-0000-0000-0000000000a1', '${U}', 'cc-${U}-stale-default'),
  ('40000000-0000-0000-0000-000000000002', 'W2 correct',    'c0000000-0000-0000-0000-0000000000a1', '${U}', 'cc-${U}-claude-default'),
  ('40000000-0000-0000-0000-000000000003', 'W3 standalone', NULL,                                   '${U}', 'cc-DEMOUSER-40000000-0000-0000-0000-000000000003-default');

-- Chat sessions: S1 is the F-01 damage class (raw channelId as contextId on a FOLDERED
-- channel) and must be repaired. S2 already correct. S3 holds a raw channelId too, but
-- its channel is FOLDERLESS — for it that value is CORRECT and must NOT be touched.
INSERT INTO chat_sessions (id, user_id, channel_id, title, context_id) VALUES
  ('50000000-0000-0000-0000-000000000001', '${U}', 'c0000000-0000-0000-0000-0000000000a1', 'S1 F-01',      'c0000000-0000-0000-0000-0000000000a1'),
  ('50000000-0000-0000-0000-000000000002', '${U}', 'c0000000-0000-0000-0000-0000000000a1', 'S2 correct',   'claude'),
  ('50000000-0000-0000-0000-000000000003', '${U}', 'c0000000-0000-0000-0000-0000000000b1', 'S3 folderless','c0000000-0000-0000-0000-0000000000b1');

-- Physical-write witnesses: xmin changes iff the row is actually UPDATEd. This is how
-- we prove the repairs are true NO-OPS for W2 / W3 / S2 / S3, not just value-preserving.
CREATE TABLE _pre_xmin_widgets       AS SELECT id, xmin::text AS x FROM widgets;
CREATE TABLE _pre_xmin_chat_sessions AS SELECT id, xmin::text AS x FROM chat_sessions;
SQL
pass "SEED: 6 channels, 4 folders, 3 widgets, 3 chat_sessions loaded (pre-013 state)"

psql_file seeded "${MIGRATION}"
pass "SEED: migration 013 applied (first run)"

# --- channels backfill --------------------------------------------------------
assert_sql seeded "channel A (folder slug 'claude') -> context_id='claude'" "
  IF (SELECT context_id FROM channels WHERE id='c0000000-0000-0000-0000-0000000000a1') <> 'claude'
  THEN RAISE EXCEPTION 'A.context_id = %', (SELECT context_id FROM channels WHERE id='c0000000-0000-0000-0000-0000000000a1'); END IF;"

assert_sql seeded "channel A -> qdrant_collection_name = literal 'cc-<user_id>-claude-default' (D-07 byte-identity)" "
  IF (SELECT qdrant_collection_name FROM channels WHERE id='c0000000-0000-0000-0000-0000000000a1')
     <> 'cc-${U}-claude-default'
  THEN RAISE EXCEPTION 'A.name = %', (SELECT qdrant_collection_name FROM channels WHERE id='c0000000-0000-0000-0000-0000000000a1'); END IF;"

assert_sql seeded "channel B (NO folder) -> context_id = channel.id (F-03 legacy branch)" "
  IF (SELECT context_id FROM channels WHERE id='c0000000-0000-0000-0000-0000000000b1')
     <> 'c0000000-0000-0000-0000-0000000000b1'
  THEN RAISE EXCEPTION 'B.context_id = %', (SELECT context_id FROM channels WHERE id='c0000000-0000-0000-0000-0000000000b1'); END IF;"

assert_sql seeded "channel C (EMPTY-STRING slug) -> context_id = channel.id, NOT '' (the NULLIF trap)" "
  IF (SELECT context_id FROM channels WHERE id='c0000000-0000-0000-0000-0000000000c1')
     <> 'c0000000-0000-0000-0000-0000000000c1'
  THEN RAISE EXCEPTION 'C.context_id = % (COALESCE without NULLIF would give the empty string)',
    (SELECT context_id FROM channels WHERE id='c0000000-0000-0000-0000-0000000000c1'); END IF;"

assert_sql seeded "channel D (NULL slug) -> context_id = channel.id" "
  IF (SELECT context_id FROM channels WHERE id='c0000000-0000-0000-0000-0000000000d1')
     <> 'c0000000-0000-0000-0000-0000000000d1'
  THEN RAISE EXCEPTION 'D.context_id = %', (SELECT context_id FROM channels WHERE id='c0000000-0000-0000-0000-0000000000d1'); END IF;"

assert_sql seeded "channel E: context_id keeps the RAW slug 'my_bot_v2' (underscores preserved — wire contract)" "
  IF (SELECT context_id FROM channels WHERE id='c0000000-0000-0000-0000-0000000000e1') <> 'my_bot_v2'
  THEN RAISE EXCEPTION 'E.context_id = % (must NOT be normalized)',
    (SELECT context_id FROM channels WHERE id='c0000000-0000-0000-0000-0000000000e1'); END IF;"

assert_sql seeded "channel E: name NORMALIZED to 'cc-<user_id>-my-bot-v2-default' (SQL regexp_replace == TS normalizeId)" "
  IF (SELECT qdrant_collection_name FROM channels WHERE id='c0000000-0000-0000-0000-0000000000e1')
     <> 'cc-${U}-my-bot-v2-default'
  THEN RAISE EXCEPTION 'E.name = %', (SELECT qdrant_collection_name FROM channels WHERE id='c0000000-0000-0000-0000-0000000000e1'); END IF;"

assert_sql seeded "channel F SPLIT-GUARD: pre-set context_id='preset' survives, and its NULL name IS backfilled" "
  IF (SELECT context_id FROM channels WHERE id='c0000000-0000-0000-0000-0000000000f1') <> 'preset'
  THEN RAISE EXCEPTION 'F.context_id was overwritten: %',
    (SELECT context_id FROM channels WHERE id='c0000000-0000-0000-0000-0000000000f1'); END IF;
  IF (SELECT qdrant_collection_name FROM channels WHERE id='c0000000-0000-0000-0000-0000000000f1')
     <> 'cc-${U}-preset-default'
  THEN RAISE EXCEPTION 'F.name = % (a single-guarded UPDATE would leave this NULL forever)',
    (SELECT qdrant_collection_name FROM channels WHERE id='c0000000-0000-0000-0000-0000000000f1'); END IF;"

assert_sql seeded "count(channels WHERE context_id IS NULL) = 0" "
  IF (SELECT count(*) FROM channels WHERE context_id IS NULL) <> 0
  THEN RAISE EXCEPTION 'null context_id rows: %', (SELECT count(*) FROM channels WHERE context_id IS NULL); END IF;"

assert_sql seeded "count(channels WHERE qdrant_collection_name IS NULL) = 0" "
  IF (SELECT count(*) FROM channels WHERE qdrant_collection_name IS NULL) <> 0
  THEN RAISE EXCEPTION 'null name rows: %', (SELECT count(*) FROM channels WHERE qdrant_collection_name IS NULL); END IF;"

# --- KC-11 widget repair ------------------------------------------------------
assert_sql seeded "widget W1 (channel-bound, STALE name) -> repaired to channel A's name" "
  IF (SELECT qdrant_collection_name FROM widgets WHERE id='40000000-0000-0000-0000-000000000001')
     <> 'cc-${U}-claude-default'
  THEN RAISE EXCEPTION 'W1.name = %', (SELECT qdrant_collection_name FROM widgets WHERE id='40000000-0000-0000-0000-000000000001'); END IF;
  IF (SELECT x FROM _pre_xmin_widgets WHERE id='40000000-0000-0000-0000-000000000001')
     = (SELECT xmin::text FROM widgets WHERE id='40000000-0000-0000-0000-000000000001')
  THEN RAISE EXCEPTION 'W1 was never physically updated'; END IF;"

assert_sql seeded "widget W2 (channel-bound, already correct) -> UNCHANGED, and the repair was a physical NO-OP (xmin stable)" "
  IF (SELECT qdrant_collection_name FROM widgets WHERE id='40000000-0000-0000-0000-000000000002')
     <> 'cc-${U}-claude-default'
  THEN RAISE EXCEPTION 'W2.name = %', (SELECT qdrant_collection_name FROM widgets WHERE id='40000000-0000-0000-0000-000000000002'); END IF;
  IF (SELECT x FROM _pre_xmin_widgets WHERE id='40000000-0000-0000-0000-000000000002')
     <> (SELECT xmin::text FROM widgets WHERE id='40000000-0000-0000-0000-000000000002')
  THEN RAISE EXCEPTION 'W2 row was rewritten (IS DISTINCT FROM guard failed)'; END IF;"

assert_sql seeded "widget W3 (STANDALONE, demo name) -> UNTOUCHED — the adopted-demo shield (xmin stable)" "
  IF (SELECT qdrant_collection_name FROM widgets WHERE id='40000000-0000-0000-0000-000000000003')
     <> 'cc-DEMOUSER-40000000-0000-0000-0000-000000000003-default'
  THEN RAISE EXCEPTION 'W3.name = % — SQL rewrote a standalone widget name (D-07 violation)',
    (SELECT qdrant_collection_name FROM widgets WHERE id='40000000-0000-0000-0000-000000000003'); END IF;
  IF (SELECT x FROM _pre_xmin_widgets WHERE id='40000000-0000-0000-0000-000000000003')
     <> (SELECT xmin::text FROM widgets WHERE id='40000000-0000-0000-0000-000000000003')
  THEN RAISE EXCEPTION 'W3 row was rewritten'; END IF;"

# --- KC-12 chat_sessions repair ----------------------------------------------
assert_sql seeded "chat_session S1 (F-01: raw channelId on a FOLDERED channel) -> repaired to 'claude'" "
  IF (SELECT context_id FROM chat_sessions WHERE id='50000000-0000-0000-0000-000000000001') <> 'claude'
  THEN RAISE EXCEPTION 'S1.context_id = %', (SELECT context_id FROM chat_sessions WHERE id='50000000-0000-0000-0000-000000000001'); END IF;"

assert_sql seeded "chat_session S2 (already 'claude') -> UNCHANGED, physical no-op (xmin stable)" "
  IF (SELECT context_id FROM chat_sessions WHERE id='50000000-0000-0000-0000-000000000002') <> 'claude'
  THEN RAISE EXCEPTION 'S2.context_id = %', (SELECT context_id FROM chat_sessions WHERE id='50000000-0000-0000-0000-000000000002'); END IF;
  IF (SELECT x FROM _pre_xmin_chat_sessions WHERE id='50000000-0000-0000-0000-000000000002')
     <> (SELECT xmin::text FROM chat_sessions WHERE id='50000000-0000-0000-0000-000000000002')
  THEN RAISE EXCEPTION 'S2 row was rewritten'; END IF;"

assert_sql seeded "chat_session S3 (raw channelId, but channel is FOLDERLESS) -> UNTOUCHED — that value is CORRECT" "
  IF (SELECT context_id FROM chat_sessions WHERE id='50000000-0000-0000-0000-000000000003')
     <> 'c0000000-0000-0000-0000-0000000000b1'
  THEN RAISE EXCEPTION 'S3.context_id = % — the IS DISTINCT FROM guard failed',
    (SELECT context_id FROM chat_sessions WHERE id='50000000-0000-0000-0000-000000000003'); END IF;
  IF (SELECT x FROM _pre_xmin_chat_sessions WHERE id='50000000-0000-0000-0000-000000000003')
     <> (SELECT xmin::text FROM chat_sessions WHERE id='50000000-0000-0000-0000-000000000003')
  THEN RAISE EXCEPTION 'S3 row was rewritten'; END IF;"

assert_sql seeded "exactly 1 of the 3 seeded chat_sessions was repaired (prod analogue: exactly 2)" "
  IF (SELECT count(*) FROM chat_sessions s JOIN _pre_xmin_chat_sessions p ON p.id = s.id
      WHERE p.x <> s.xmin::text) <> 1
  THEN RAISE EXCEPTION 'repaired session count = %',
    (SELECT count(*) FROM chat_sessions s JOIN _pre_xmin_chat_sessions p ON p.id = s.id WHERE p.x <> s.xmin::text); END IF;"

assert_sql seeded "exactly 1 of the 3 seeded widgets was repaired (prod analogue: 0 — prod has no widgets)" "
  IF (SELECT count(*) FROM widgets w JOIN _pre_xmin_widgets p ON p.id = w.id
      WHERE p.x <> w.xmin::text) <> 1
  THEN RAISE EXCEPTION 'repaired widget count = %',
    (SELECT count(*) FROM widgets w JOIN _pre_xmin_widgets p ON p.id = w.id WHERE p.x <> w.xmin::text); END IF;"

# ---------------------------------------------------------------------------
# 7. IDEMPOTENCY — a second apply must change nothing.
# ---------------------------------------------------------------------------
psql_scalar seeded "CREATE TABLE _snap2 AS SELECT id, context_id, qdrant_collection_name, xmin::text AS x FROM channels;" >/dev/null
psql_file seeded "${MIGRATION}"
pass "IDEMPOTENCY: migration 013 applied a SECOND time without error"

assert_sql seeded "second apply: every channel value identical AND not one channel row physically rewritten" "
  IF (SELECT count(*) FROM channels c JOIN _snap2 s ON s.id = c.id
      WHERE c.context_id IS DISTINCT FROM s.context_id
         OR c.qdrant_collection_name IS DISTINCT FROM s.qdrant_collection_name) <> 0
  THEN RAISE EXCEPTION 'second apply changed channel values'; END IF;
  IF (SELECT count(*) FROM channels c JOIN _snap2 s ON s.id = c.id WHERE c.xmin::text <> s.x) <> 0
  THEN RAISE EXCEPTION 'second apply rewrote % channel rows (guards are not holding)',
    (SELECT count(*) FROM channels c JOIN _snap2 s ON s.id = c.id WHERE c.xmin::text <> s.x); END IF;"

# ---------------------------------------------------------------------------
# 8. ROLLBACK, then RE-APPLY.
# ---------------------------------------------------------------------------
psql_file seeded "${MIGRATION_DOWN}"
assert_sql seeded "ROLLBACK: both channels columns are gone" "
  IF (SELECT count(*) FROM information_schema.columns
      WHERE table_name='channels' AND column_name IN ('context_id','qdrant_collection_name')) <> 0
  THEN RAISE EXCEPTION 'columns survived the rollback'; END IF;"

psql_file seeded "${MIGRATION}"
assert_sql seeded "RE-APPLY after rollback: backfill lands again (A='claude', E raw+normalized, no NULLs)" "
  IF (SELECT count(*) FROM channels WHERE context_id IS NULL OR qdrant_collection_name IS NULL) <> 0
  THEN RAISE EXCEPTION 'NULLs after re-apply'; END IF;
  IF (SELECT qdrant_collection_name FROM channels WHERE id='c0000000-0000-0000-0000-0000000000a1')
     <> 'cc-${U}-claude-default' THEN RAISE EXCEPTION 'A.name wrong after re-apply'; END IF;
  IF (SELECT context_id FROM channels WHERE id='c0000000-0000-0000-0000-0000000000e1') <> 'my_bot_v2'
     THEN RAISE EXCEPTION 'E.context_id wrong after re-apply'; END IF;
  IF (SELECT qdrant_collection_name FROM channels WHERE id='c0000000-0000-0000-0000-0000000000e1')
     <> 'cc-${U}-my-bot-v2-default' THEN RAISE EXCEPTION 'E.name wrong after re-apply'; END IF;"

# Channel F's 'preset' identity lived in the dropped column, so after a rollback it is
# GONE — F now correctly re-derives through the folderless branch. Pin that, so nobody
# later mistakes it for a backfill bug.
assert_sql seeded "RE-APPLY: channel F re-derives to its channel.id (its 'preset' identity died with the dropped column)" "
  IF (SELECT context_id FROM channels WHERE id='c0000000-0000-0000-0000-0000000000f1')
     <> 'c0000000-0000-0000-0000-0000000000f1'
  THEN RAISE EXCEPTION 'F.context_id = %', (SELECT context_id FROM channels WHERE id='c0000000-0000-0000-0000-0000000000f1'); END IF;"

# ---------------------------------------------------------------------------
# 9. Summary
# ---------------------------------------------------------------------------
echo
if [ "${FAILURES}" -eq 0 ]; then
  echo "=== ALL CHECKS PASSED — migration 013 validated in both orders ==="
  exit 0
fi
echo "=== ${FAILURES} CHECK(S) FAILED ==="
exit 1
