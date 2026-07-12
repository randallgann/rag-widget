#!/usr/bin/env bash
#
# validate-migration-014.sh — Docker validation for migration 014 (Phase 24 / KC-3).
#
# ##############################################################################
# # THIS SCRIPT NEVER TOUCHES A REAL DATABASE.                                 #
# #                                                                            #
# # It only ever talks to a DISPOSABLE postgres:15 container named             #
# # `migtest014`, which it creates and destroys itself. It reads no DB env      #
# # vars, opens no connection to the cluster, and runs no kubectl. Migration    #
# # 014 is applied to production ONLY by the api-service init container, at the #
# # operator's deploy gate. Do not add a "convenience" flag to point this at a  #
# # real DB.                                                                    #
# ##############################################################################
#
# What it proves:
#   1. THREE schema orders converge on an identical channels/widgets/
#      knowledge_contexts schema:
#        A  fresh init.sql
#        B  KC-2-baseline init.sql + 014
#        C  origin/main init.sql + 013 + 014   <-- THE REAL PRODUCTION PATH.
#      C is not optional: this branch is stacked (kc3 -> kc2 -> kc1) and NEITHER
#      013 NOR 014 has shipped, so the init container will apply both in sequence
#      against a pre-013 schema.
#   2. Both baselines are genuinely of the era they claim (see section 1). A
#      contaminated baseline turns an "upgrade" order into a second copy of the
#      fresh order and the convergence diff passes FOR THE WRONG REASON — a FALSE
#      PASS. The script hard-fails rather than run in that state.
#   3. The KC-15 backfill is collision-safe: both collision classes (two channels
#      of one user sharing a folder slug; a standalone widget whose slug equals a
#      channel's context_id) converge on ONE row that both entities point at.
#   4. D-07: channels.context_id, channels.qdrant_collection_name and
#      widgets.qdrant_collection_name are BYTE-IDENTICAL across the migration, and
#      the collection name REBUILT from each knowledge_contexts row equals the name
#      already stored on the channel. folders and chat_sessions are physically
#      untouched (xmin witnesses).
#   5. The migration is re-runnable (second apply rewrites ZERO rows) and
#      rollback-able.
#   6. --self-test: the harness IS CAPABLE OF FAILING. Six deliberately broken
#      copies of the migration are each rejected by the seeded suite. A validation
#      that cannot fail proves nothing.
#
# Usage:
#   bash scripts/validate-migration-014.sh              # validate
#   bash scripts/validate-migration-014.sh --self-test  # mutation-test the harness

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MIGRATION="${REPO_ROOT}/database/migrations/014_knowledge_contexts.sql"
MIGRATION_DOWN="${REPO_ROOT}/database/migrations/014_knowledge_contexts.down.sql"
MIGRATION_013="${REPO_ROOT}/database/migrations/013_channel_context_identity.sql"
INIT_CURRENT="${REPO_ROOT}/database/init.sql"

# Distinctly-named snapshots. NOT /tmp/init.sql.prior-release — a stale copy from the
# 013 run may be sitting there and it is the WRONG baseline for 014.
KC2_SNAPSHOT="/tmp/init.sql.kc2-baseline"
PRE_SNAPSHOT="/tmp/init.sql.premigration"

CONTAINER="migtest014"
WORKDIR="$(mktemp -d)"

SELF_TEST=0
[ "${1:-}" = "--self-test" ] && SELF_TEST=1

FAILURES=0

# Seed identities (exported for the heredoc + assertions).
U1='11111111-1111-1111-1111-111111111111'
U2='22222222-2222-2222-2222-222222222222'
UD='00000000-0000-0000-0000-000000000001'   # the demo system account
F_CLAUDE_U1='f0000000-0000-0000-0000-00000000000a'
F_AINEWS_U1='f0000000-0000-0000-0000-00000000000b'
F_CLAUDE_U2='f0000000-0000-0000-0000-00000000000c'
CH1='c0000000-0000-0000-0000-0000000000c1'
CH2='c0000000-0000-0000-0000-0000000000c2'
CH3='c0000000-0000-0000-0000-0000000000c3'
CH4='c0000000-0000-0000-0000-0000000000c4'
CH5='c0000000-0000-0000-0000-0000000000c5'
W1='40000000-0000-0000-0000-000000000001'
W2='40000000-0000-0000-0000-000000000002'
W3='40000000-0000-0000-0000-000000000003'
W4='40000000-0000-0000-0000-000000000004'
W5='40000000-0000-0000-0000-000000000005'
W6='40000000-0000-0000-0000-000000000006'
W7='40000000-0000-0000-0000-000000000007'
W8='40000000-0000-0000-0000-000000000008'

# THE EXPECTED knowledge_contexts ROW COUNT FOR THE SEED SET IS 8.
#   (U1,'claude')   <- CH1 + CH2 (same-user/same-slug collision) + W4 (cross-entity collision)
#   (U2,'claude')   <- CH3 (same slug, DIFFERENT user -> a distinct row)
#   (U1,'ai-news')  <- CH4
#   (U1, CH5.id)    <- CH5 (folderless)
#   (U1,'my-bot')   <- W3  (standalone)
#   (UD, W5.id)     <- W5  (demo)
#   (U1, W6.id)     <- W6  (ADOPTED demo -> the ADOPTING user's pair)
#   (U1, W8.id)     <- W8  (empty-string slug -> falls through to the id)
# W1/W2 create NONE (they share their channels' rows). W4 creates NONE. W7 creates
# NONE (NULL user_id).
EXPECTED_ROWS=8

cleanup() {
  docker rm -f "${CONTAINER}" >/dev/null 2>&1 || true
  rm -rf "${WORKDIR}"
}
trap cleanup EXIT

pass() { echo "PASS  $*"; }
fail() { echo "FAIL  $*"; FAILURES=$((FAILURES + 1)); }
die()  { echo "FATAL $*" >&2; exit 1; }

psql_db()     { docker exec -i "${CONTAINER}" psql -U postgres -d "$1" -v ON_ERROR_STOP=1 -q; }
psql_file()   { psql_db "$1" < "$2" >/dev/null; }
psql_scalar() { docker exec -i "${CONTAINER}" psql -U postgres -d "$1" -v ON_ERROR_STOP=1 -tA -c "$2"; }

# --- Suite-scoped PASS/FAIL -------------------------------------------------
# The seeded suite is a FUNCTION parameterised by (db, migration file) so that both
# the real run and every mutation run execute THE SAME assertions. Its results go
# into SUITE_FAILURES, not straight into the global tally: in --self-test a mutated
# run is EXPECTED to fail, and it is the ABSENCE of failure that is the bug.
SUITE_FAILURES=0
SUITE_FAILED_LABELS=""
SUITE_QUIET=0

s_pass() { [ "${SUITE_QUIET}" -eq 1 ] || echo "PASS  $*"; }
s_fail() {
  SUITE_FAILURES=$((SUITE_FAILURES + 1))
  SUITE_FAILED_LABELS="${SUITE_FAILED_LABELS}
      - $1"
  [ "${SUITE_QUIET}" -eq 1 ] || echo "FAIL  $*"
}

# Assertion DO-block: PASS/FAIL on whether it raises.
assert_sql() {
  local db="$1" label="$2" body="$3"
  if echo "DO \$\$ BEGIN ${body} END \$\$;" | psql_db "${db}" >/dev/null 2>"${WORKDIR}/err"; then
    s_pass "${label}"
  else
    s_fail "${label} :: $(grep -m1 -E 'ERROR|EXCEPTION' "${WORKDIR}/err" | head -c 300 || true)"
  fi
}

# ---------------------------------------------------------------------------
# 0. Preconditions
# ---------------------------------------------------------------------------
[ -f "${MIGRATION}" ]      || die "missing ${MIGRATION}"
[ -f "${MIGRATION_DOWN}" ] || die "missing ${MIGRATION_DOWN}"
[ -f "${MIGRATION_013}" ]  || die "missing ${MIGRATION_013}"
[ -f "${INIT_CURRENT}" ]   || die "missing ${INIT_CURRENT}"
command -v docker >/dev/null 2>&1 || die "docker is required"

# ---------------------------------------------------------------------------
# 1. Resolve BOTH baselines — and fail loudly if either is of the wrong era.
#
#    This branch is STACKED (feat/v15-kc3-entity -> kc2 -> kc1) and KC-1/KC-2 are
#    UNMERGED, so origin/main does NOT contain 013's columns. The two orders need
#    two DIFFERENT baselines:
#
#      KC2_INIT — the KC-2 state: HAS 013's context_id ALTER, LACKS knowledge_contexts.
#      PRE_INIT — the pre-013 state (= what production's schema actually is today):
#                 LACKS 013's context_id ALTER.
#
#    Copying 013's single origin/main fallback here would be a BUG: 014's backfill
#    READS channels.context_id, which an origin/main init.sql does not have, so
#    Order B would error out (or, worse, get "fixed" by weakening the migration).
#
#    Never fall back to the working-tree init.sql for either.
# ---------------------------------------------------------------------------
KC2_INIT="${WORKDIR}/init.kc2.sql"
PRE_INIT="${WORKDIR}/init.pre.sql"

if [ -f "${KC2_SNAPSHOT}" ]; then
  cp "${KC2_SNAPSHOT}" "${KC2_INIT}"
  KC2_SOURCE="${KC2_SNAPSHOT} (pre-edit snapshot)"
elif git -C "${REPO_ROOT}" show feat/v15-kc2-identity:database/init.sql > "${KC2_INIT}" 2>/dev/null; then
  KC2_SOURCE="feat/v15-kc2-identity:database/init.sql"
else
  die "cannot resolve a KC-2-baseline init.sql (no ${KC2_SNAPSHOT}, no feat/v15-kc2-identity). \
Order B would be meaningless. Refusing to run."
fi
echo "KC-2 baseline init.sql  <- ${KC2_SOURCE}"

if [ -f "${PRE_SNAPSHOT}" ]; then
  cp "${PRE_SNAPSHOT}" "${PRE_INIT}"
  PRE_SOURCE="${PRE_SNAPSHOT} (pre-edit snapshot)"
elif git -C "${REPO_ROOT}" show origin/main:database/init.sql > "${PRE_INIT}" 2>/dev/null; then
  PRE_SOURCE="origin/main:database/init.sql (released baseline)"
else
  die "cannot resolve a pre-013 init.sql (no ${PRE_SNAPSHOT}, no origin/main). \
Order C — the REAL production path — would be meaningless. Refusing to run."
fi
echo "pre-013 baseline init.sql <- ${PRE_SOURCE}"

# The two assertions that make a false PASS impossible.
grep -q "ADD COLUMN IF NOT EXISTS context_id" "${KC2_INIT}" \
  || die "KC-2 baseline is the WRONG ERA — it has no context_id ALTER, so it is not the KC-2 state. Refusing to run."
if grep -qi "knowledge_contexts" "${KC2_INIT}"; then
  die "KC-2 baseline is CONTAMINATED — it already contains knowledge_contexts. Order B would silently be a \
second Order A (a FALSE PASS). Re-snapshot from BEFORE this plan's edits. Refusing to run."
fi
pass "KC-2 baseline is the right era (HAS context_id ALTER) and uncontaminated (NO knowledge_contexts)"

if grep -q "ADD COLUMN IF NOT EXISTS context_id" "${PRE_INIT}"; then
  die "pre-013 baseline is CONTAMINATED — it already contains 013's context_id ALTER, so it is not pre-013. \
Order C would not be the production path. Refusing to run."
fi
grep -qi "knowledge_contexts" "${PRE_INIT}" \
  && die "pre-013 baseline already contains knowledge_contexts. Refusing to run."
pass "pre-013 baseline is the right era (NO context_id ALTER, NO knowledge_contexts) — Order C is the real prod path"

# ---------------------------------------------------------------------------
# 2. Disposable Postgres
# ---------------------------------------------------------------------------
docker rm -f "${CONTAINER}" >/dev/null 2>&1 || true
docker run -d --rm --name "${CONTAINER}" \
  -e POSTGRES_PASSWORD=test -e POSTGRES_DB=ragwidget \
  postgres:15 >/dev/null

echo -n "waiting for postgres"
for _ in $(seq 1 60); do
  if docker exec "${CONTAINER}" pg_isready -U postgres >/dev/null 2>&1; then break; fi
  echo -n "."
  sleep 1
done
echo
docker exec "${CONTAINER}" pg_isready -U postgres >/dev/null 2>&1 || die "postgres never became ready"

# ---------------------------------------------------------------------------
# 3. Seed + assert — THE SUITE. Parameterised by (db, migration file).
#
#    Builds a pre-013 database, seeds every branch and both collision classes,
#    applies 013, snapshots physical state (xmin), applies THE GIVEN migration file,
#    and asserts. --self-test reruns this exact function against mutated migrations.
# ---------------------------------------------------------------------------
run_seeded_suite() {
  local db="$1" mig="$2"

  SUITE_FAILURES=0
  SUITE_FAILED_LABELS=""

  psql_scalar postgres "DROP DATABASE IF EXISTS ${db};" >/dev/null
  psql_scalar postgres "CREATE DATABASE ${db};" >/dev/null
  psql_file "${db}" "${PRE_INIT}"

  # NB: unquoted heredoc so ${U1} etc. expand — never put backticks inside it.
  #
  # The DEMO account (${UD}) is ALREADY SEEDED BY init.sql itself, so it is inserted
  # with ON CONFLICT DO NOTHING rather than plainly — a bare INSERT raises a duplicate-key
  # error, which (with ON_ERROR_STOP=1) aborts the WHOLE seed heredoc and leaves an EMPTY
  # database that most assertions below then pass VACUOUSLY. The SEED SANITY gate right
  # after this block is the backstop that makes that failure mode impossible to miss.
  if ! psql_db "${db}" >/dev/null <<SQL
INSERT INTO users (id, email, name, auth0_id) VALUES
  ('${U1}', 'u1@example.com',   'User One',     'auth0|u1'),
  ('${U2}', 'u2@example.com',   'User Two',     'auth0|u2')
ON CONFLICT (id) DO NOTHING;
INSERT INTO users (id, email, name, auth0_id) VALUES
  ('${UD}', 'demo-validator@example.com', 'Demo Account', 'auth0|demo-validator')
ON CONFLICT (id) DO NOTHING;

-- U1 and U2 EACH own a 'claude' folder. This is real production shape, and it is
-- exactly why UNIQUE is on the PAIR and not on context_id alone.
INSERT INTO folders (id, user_id, name, slug) VALUES
  ('${F_CLAUDE_U1}', '${U1}', 'Claude',  'claude'),
  ('${F_AINEWS_U1}', '${U1}', 'AI News', 'ai-news'),
  ('${F_CLAUDE_U2}', '${U2}', 'Claude',  'claude');

INSERT INTO channels (id, name, user_id, folder_id) VALUES
  ('${CH1}', 'CH1 U1 claude',      '${U1}', '${F_CLAUDE_U1}'),
  ('${CH2}', 'CH2 U1 claude DUP',  '${U1}', '${F_CLAUDE_U1}'),  -- SAME (user, context) as CH1
  ('${CH3}', 'CH3 U2 claude',      '${U2}', '${F_CLAUDE_U2}'),  -- same slug, DIFFERENT user
  ('${CH4}', 'CH4 U1 ai-news',     '${U1}', '${F_AINEWS_U1}'),
  ('${CH5}', 'CH5 U1 folderless',  '${U1}', NULL);              -- F-03 legacy -> context = channel id

-- W1/W2 channel-bound. W3 standalone. W4 standalone whose slug COLLIDES with CH1's
-- context_id for the SAME user. W5 demo. W6 ADOPTED demo (user_id = U1, but its stored
-- name is still under the DEMO account — the shield). W7 has a NULL user_id. W8 has an
-- EMPTY-STRING slug (not NULL) — the NULLIF trap.
INSERT INTO widgets (id, name, channel_id, user_id, slug, is_demo, qdrant_collection_name) VALUES
  ('${W1}', 'W1 bound CH1',   '${CH1}', '${U1}', NULL,      false, 'cc-${U1}-stale-default'),
  ('${W2}', 'W2 bound CH4',   '${CH4}', '${U1}', NULL,      false, 'cc-${U1}-ai-news-default'),
  ('${W3}', 'W3 standalone',  NULL,     '${U1}', 'my-bot',  false, 'cc-${U1}-my-bot-default'),
  ('${W4}', 'W4 slug=claude', NULL,     '${U1}', 'claude',  false, 'cc-${U1}-claude-default'),
  ('${W5}', 'W5 demo',        NULL,     '${UD}', NULL,      true,  'cc-${UD}-${W5}-default'),
  ('${W6}', 'W6 adopted',     NULL,     '${U1}', NULL,      false, 'cc-${UD}-${W6}-default'),
  ('${W7}', 'W7 no user',     NULL,     NULL,    NULL,      false, NULL),
  ('${W8}', 'W8 empty slug',  NULL,     '${U1}', '',        false, 'cc-${U1}-${W8}-default');

INSERT INTO chat_sessions (id, user_id, channel_id, title, context_id) VALUES
  ('50000000-0000-0000-0000-000000000001', '${U1}', '${CH1}', 'S1', 'claude'),
  ('50000000-0000-0000-0000-000000000002', '${U1}', '${CH1}', 'S2', 'claude');
SQL
  then
    s_fail "SEED: the seed script FAILED to apply — every assertion below would be vacuous"
    return 1
  fi

  # --- SEED SANITY GATE ------------------------------------------------------
  # THE MOST IMPORTANT CHECK IN THIS FILE. Almost every assertion below is of the form
  # "count(rows violating X) = 0", which is TRIVIALLY TRUE ON AN EMPTY TABLE. If the seed
  # silently failed to load, this harness would report a wall of PASSes while proving
  # NOTHING. (That is not hypothetical — it is exactly what happened on the first run of
  # this script, when a duplicate-key error on the demo account aborted the seed and ten
  # assertions passed against an empty database.) Refuse to continue unless the seed is
  # EXACTLY what the assertions assume.
  local counts
  counts=$(psql_scalar "${db}" "SELECT
      (SELECT count(*) FROM channels) || '/' ||
      (SELECT count(*) FROM widgets) || '/' ||
      (SELECT count(*) FROM folders) || '/' ||
      (SELECT count(*) FROM chat_sessions) || '/' ||
      (SELECT count(*) FROM users WHERE id IN ('${U1}','${U2}','${UD}'));")
  if [ "${counts}" = "5/8/3/2/3" ]; then
    s_pass "SEED SANITY: 5 channels / 8 widgets / 3 folders / 2 chat_sessions / 3 users — assertions are non-vacuous"
  else
    s_fail "SEED SANITY: expected 5/8/3/2/3 (channels/widgets/folders/sessions/users), got ${counts} — \
the seed did not load, so every 'count(violations)=0' assertion below would pass VACUOUSLY. Refusing to continue."
    return 1
  fi

  # 013 first: it materializes channels.context_id, which 014's backfill READS.
  psql_file "${db}" "${MIGRATION_013}"

  # Physical/value witnesses, taken AFTER 013 and BEFORE 014, so they measure 014 alone.
  psql_db "${db}" >/dev/null <<'SQL'
CREATE TABLE _pre014_channels      AS SELECT id, context_id, qdrant_collection_name, xmin::text AS x FROM channels;
CREATE TABLE _pre014_widgets       AS SELECT id, qdrant_collection_name, xmin::text AS x FROM widgets;
CREATE TABLE _pre014_folders       AS SELECT id, slug, xmin::text AS x FROM folders;
CREATE TABLE _pre014_chat_sessions AS SELECT id, context_id, xmin::text AS x FROM chat_sessions;
SQL

  # ---- APPLY 014 (may legitimately ERROR under a mutation) ----
  if psql_file "${db}" "${mig}" 2>"${WORKDIR}/miglog"; then
    s_pass "SEED: migration 014 applied (first run)"
  else
    s_fail "SEED: migration 014 FAILED to apply :: $(grep -m1 -E 'ERROR' "${WORKDIR}/miglog" | head -c 200 || true)"
  fi

  # --- row count / collisions ------------------------------------------------
  assert_sql "${db}" "(1) knowledge_contexts row count = ${EXPECTED_ROWS}" "
    IF (SELECT count(*) FROM knowledge_contexts) <> ${EXPECTED_ROWS}
    THEN RAISE EXCEPTION 'row count = %, rows: %',
      (SELECT count(*) FROM knowledge_contexts),
      (SELECT string_agg(user_id::text || '/' || context_id || '/' || origin, ', ' ORDER BY context_id) FROM knowledge_contexts);
    END IF;"

  assert_sql "${db}" "(2) COLLISION A: CH1 and CH2 (same user, same folder slug) share ONE row" "
    IF (SELECT knowledge_context_id FROM channels WHERE id='${CH1}')
       IS DISTINCT FROM (SELECT knowledge_context_id FROM channels WHERE id='${CH2}')
    THEN RAISE EXCEPTION 'CH1 kc=% but CH2 kc=%',
      (SELECT knowledge_context_id FROM channels WHERE id='${CH1}'),
      (SELECT knowledge_context_id FROM channels WHERE id='${CH2}'); END IF;
    IF (SELECT knowledge_context_id FROM channels WHERE id='${CH1}') IS NULL
    THEN RAISE EXCEPTION 'CH1 is unlinked'; END IF;"

  assert_sql "${db}" "(3) TENANT ISOLATION: CH3 (same slug, DIFFERENT user) gets a DISTINCT row" "
    IF (SELECT knowledge_context_id FROM channels WHERE id='${CH3}')
       = (SELECT knowledge_context_id FROM channels WHERE id='${CH1}')
    THEN RAISE EXCEPTION 'U2 channel shares U1 context row — cross-tenant leak'; END IF;
    IF (SELECT kc.user_id FROM knowledge_contexts kc JOIN channels c ON c.knowledge_context_id=kc.id WHERE c.id='${CH3}')
       <> '${U2}' THEN RAISE EXCEPTION 'CH3 row is not owned by U2'; END IF;"

  assert_sql "${db}" "(4) COLLISION B: W4 (slug='claude') attaches to CH1's EXISTING row — one row, two entities" "
    IF (SELECT knowledge_context_id FROM widgets WHERE id='${W4}')
       IS DISTINCT FROM (SELECT knowledge_context_id FROM channels WHERE id='${CH1}')
    THEN RAISE EXCEPTION 'W4 kc=% but CH1 kc=% — a duplicate row was minted',
      (SELECT knowledge_context_id FROM widgets WHERE id='${W4}'),
      (SELECT knowledge_context_id FROM channels WHERE id='${CH1}'); END IF;"

  assert_sql "${db}" "(5) KC-15 UNIVERSAL: every channel-bound widget shares its CHANNEL's row" "
    IF (SELECT count(*) FROM widgets w JOIN channels c ON w.channel_id = c.id
        WHERE w.knowledge_context_id IS DISTINCT FROM c.knowledge_context_id) <> 0
    THEN RAISE EXCEPTION '% channel-bound widget(s) do not share their channel''s context row',
      (SELECT count(*) FROM widgets w JOIN channels c ON w.channel_id = c.id
       WHERE w.knowledge_context_id IS DISTINCT FROM c.knowledge_context_id); END IF;"

  assert_sql "${db}" "(6) origin: CH1=channel, W3=widget, W5=demo, W6=widget (adopted), W4->channel's row" "
    IF (SELECT kc.origin FROM knowledge_contexts kc JOIN channels c ON c.knowledge_context_id=kc.id WHERE c.id='${CH1}') <> 'channel'
      THEN RAISE EXCEPTION 'CH1 origin wrong'; END IF;
    IF (SELECT kc.origin FROM knowledge_contexts kc JOIN widgets w ON w.knowledge_context_id=kc.id WHERE w.id='${W3}') <> 'widget'
      THEN RAISE EXCEPTION 'W3 origin wrong'; END IF;
    IF (SELECT kc.origin FROM knowledge_contexts kc JOIN widgets w ON w.knowledge_context_id=kc.id WHERE w.id='${W5}') <> 'demo'
      THEN RAISE EXCEPTION 'W5 origin wrong'; END IF;
    IF (SELECT kc.origin FROM knowledge_contexts kc JOIN widgets w ON w.knowledge_context_id=kc.id WHERE w.id='${W6}') <> 'widget'
      THEN RAISE EXCEPTION 'W6 (adopted, is_demo=false) origin wrong'; END IF;
    IF (SELECT kc.origin FROM knowledge_contexts kc JOIN widgets w ON w.knowledge_context_id=kc.id WHERE w.id='${W4}') <> 'channel'
      THEN RAISE EXCEPTION 'W4 must ride the CHANNEL row (origin=channel)'; END IF;"

  assert_sql "${db}" "(7) W7 (NULL user_id): no row, NULL FK, migration did not crash" "
    IF (SELECT knowledge_context_id FROM widgets WHERE id='${W7}') IS NOT NULL
      THEN RAISE EXCEPTION 'W7 was linked despite a NULL user_id'; END IF;
    IF (SELECT count(*) FROM knowledge_contexts WHERE context_id = '${W7}') <> 0
      THEN RAISE EXCEPTION 'a context row was minted for the NULL-user widget'; END IF;"

  assert_sql "${db}" "(8) every channel is linked: count(channels WHERE knowledge_context_id IS NULL) = 0" "
    IF (SELECT count(*) FROM channels WHERE knowledge_context_id IS NULL) <> 0
    THEN RAISE EXCEPTION '% unlinked channel(s)', (SELECT count(*) FROM channels WHERE knowledge_context_id IS NULL); END IF;"

  assert_sql "${db}" "(8b) W8 (EMPTY-STRING slug) -> context_id = W8.id, NEVER '' (the NULLIF trap)" "
    IF (SELECT kc.context_id FROM knowledge_contexts kc JOIN widgets w ON w.knowledge_context_id=kc.id WHERE w.id='${W8}')
       <> '${W8}'
    THEN RAISE EXCEPTION 'W8 context_id = ''%'' (COALESCE without NULLIF gives the empty string)',
      (SELECT kc.context_id FROM knowledge_contexts kc JOIN widgets w ON w.knowledge_context_id=kc.id WHERE w.id='${W8}'); END IF;
    IF (SELECT count(*) FROM knowledge_contexts WHERE context_id = '') <> 0
    THEN RAISE EXCEPTION 'an empty-string context_id was registered — it names no collection that exists'; END IF;"

  assert_sql "${db}" "(8c) W6 (ADOPTED demo) -> pair is (ADOPTING user U1, W6.id), not the demo account" "
    IF (SELECT kc.user_id FROM knowledge_contexts kc JOIN widgets w ON w.knowledge_context_id=kc.id WHERE w.id='${W6}')
       <> '${U1}'
    THEN RAISE EXCEPTION 'W6 context row is owned by % — must be the ADOPTING user (the D-01 wire unit resolveForWidget returns today)',
      (SELECT kc.user_id FROM knowledge_contexts kc JOIN widgets w ON w.knowledge_context_id=kc.id WHERE w.id='${W6}'); END IF;
    IF (SELECT kc.context_id FROM knowledge_contexts kc JOIN widgets w ON w.knowledge_context_id=kc.id WHERE w.id='${W6}')
       <> '${W6}'
    THEN RAISE EXCEPTION 'W6 context_id must be its own id'; END IF;"

  # --- D-07: the whole point -------------------------------------------------
  assert_sql "${db}" "(9) D-07: channels.context_id + qdrant_collection_name BYTE-IDENTICAL across 014" "
    IF (SELECT count(*) FROM channels c JOIN _pre014_channels p ON p.id = c.id
        WHERE c.context_id IS DISTINCT FROM p.context_id
           OR c.qdrant_collection_name IS DISTINCT FROM p.qdrant_collection_name) <> 0
    THEN RAISE EXCEPTION '014 rewrote a channel identity/collection name — D-07 VIOLATION'; END IF;
    IF (SELECT count(*) FROM channels c JOIN _pre014_channels p ON p.id = c.id WHERE c.xmin::text <> p.x) <> 5
    THEN RAISE EXCEPTION 'expected exactly 5 channel rows touched (FK link only), got %',
      (SELECT count(*) FROM channels c JOIN _pre014_channels p ON p.id = c.id WHERE c.xmin::text <> p.x); END IF;"

  assert_sql "${db}" "(10) D-07: widgets.qdrant_collection_name BYTE-IDENTICAL across 014 (incl. the adopted-demo shield)" "
    IF (SELECT count(*) FROM widgets w JOIN _pre014_widgets p ON p.id = w.id
        WHERE w.qdrant_collection_name IS DISTINCT FROM p.qdrant_collection_name) <> 0
    THEN RAISE EXCEPTION '014 rewrote % widget collection name(s) — D-07 VIOLATION',
      (SELECT count(*) FROM widgets w JOIN _pre014_widgets p ON p.id = w.id
       WHERE w.qdrant_collection_name IS DISTINCT FROM p.qdrant_collection_name); END IF;
    IF (SELECT qdrant_collection_name FROM widgets WHERE id='${W6}') <> 'cc-${UD}-${W6}-default'
    THEN RAISE EXCEPTION 'the adopted-demo SHIELD was rewritten (W6 name = %) — D-07 VIOLATION: its vectors live under the DEMO account and this name is the only record of that',
      (SELECT qdrant_collection_name FROM widgets WHERE id='${W6}'); END IF;"

  assert_sql "${db}" "(11) NAME REPRODUCTION: name rebuilt from each kc row == the channel's ALREADY-STORED name" "
    IF (SELECT count(*) FROM channels c JOIN knowledge_contexts kc ON kc.id = c.knowledge_context_id
        WHERE c.qdrant_collection_name IS DISTINCT FROM
          'cc-' || regexp_replace(kc.user_id::text, '[^a-zA-Z0-9]', '-', 'g')
              || '-' || regexp_replace(kc.context_id, '[^a-zA-Z0-9]', '-', 'g')
              || '-default') <> 0
    THEN RAISE EXCEPTION '% channel(s): the name rebuilt from the kc row does NOT match the live collection name',
      (SELECT count(*) FROM channels c JOIN knowledge_contexts kc ON kc.id = c.knowledge_context_id
       WHERE c.qdrant_collection_name IS DISTINCT FROM
         'cc-' || regexp_replace(kc.user_id::text, '[^a-zA-Z0-9]', '-', 'g')
             || '-' || regexp_replace(kc.context_id, '[^a-zA-Z0-9]', '-', 'g') || '-default'); END IF;"

  assert_sql "${db}" "(12) folders: ZERO rows physically rewritten (xmin witness)" "
    IF (SELECT count(*) FROM folders f JOIN _pre014_folders p ON p.id = f.id WHERE f.xmin::text <> p.x) <> 0
    THEN RAISE EXCEPTION '014 physically rewrote % folder row(s) — it must never touch folders',
      (SELECT count(*) FROM folders f JOIN _pre014_folders p ON p.id = f.id WHERE f.xmin::text <> p.x); END IF;"

  assert_sql "${db}" "(13) chat_sessions: ZERO rows physically rewritten (xmin witness)" "
    IF (SELECT count(*) FROM chat_sessions s JOIN _pre014_chat_sessions p ON p.id = s.id WHERE s.xmin::text <> p.x) <> 0
    THEN RAISE EXCEPTION '014 physically rewrote % chat_session row(s)',
      (SELECT count(*) FROM chat_sessions s JOIN _pre014_chat_sessions p ON p.id = s.id WHERE s.xmin::text <> p.x); END IF;"

  # --- prod analogue ---------------------------------------------------------
  assert_sql "${db}" "(P) PROD ANALOGUE: #origin='channel' rows == count(DISTINCT (user_id, context_id)) over channels" "
    IF (SELECT count(*) FROM knowledge_contexts WHERE origin='channel')
       <> (SELECT count(DISTINCT (user_id, context_id)) FROM channels WHERE context_id IS NOT NULL)
    THEN RAISE EXCEPTION 'channel-origin rows=% but distinct channel pairs=%',
      (SELECT count(*) FROM knowledge_contexts WHERE origin='channel'),
      (SELECT count(DISTINCT (user_id, context_id)) FROM channels WHERE context_id IS NOT NULL); END IF;"

  # --- idempotency -----------------------------------------------------------
  psql_scalar "${db}" "CREATE TABLE _snap2_channels AS SELECT id, knowledge_context_id, xmin::text AS x FROM channels;" >/dev/null
  psql_scalar "${db}" "CREATE TABLE _snap2_widgets  AS SELECT id, knowledge_context_id, xmin::text AS x FROM widgets;"  >/dev/null

  if psql_file "${db}" "${mig}" 2>"${WORKDIR}/miglog2"; then
    s_pass "(14a) IDEMPOTENCY: 014 applied a SECOND time without error"
  else
    s_fail "(14a) IDEMPOTENCY: second apply ERRORED :: $(grep -m1 -E 'ERROR' "${WORKDIR}/miglog2" | head -c 200 || true)"
  fi

  assert_sql "${db}" "(14b) IDEMPOTENCY: second apply rewrote ZERO channel/widget rows, count still ${EXPECTED_ROWS}" "
    IF (SELECT count(*) FROM channels c JOIN _snap2_channels s ON s.id=c.id WHERE c.xmin::text <> s.x) <> 0
    THEN RAISE EXCEPTION 'second apply rewrote % channel row(s) — the IS NULL guards are not holding',
      (SELECT count(*) FROM channels c JOIN _snap2_channels s ON s.id=c.id WHERE c.xmin::text <> s.x); END IF;
    IF (SELECT count(*) FROM widgets w JOIN _snap2_widgets s ON s.id=w.id WHERE w.xmin::text <> s.x) <> 0
    THEN RAISE EXCEPTION 'second apply rewrote % widget row(s)',
      (SELECT count(*) FROM widgets w JOIN _snap2_widgets s ON s.id=w.id WHERE w.xmin::text <> s.x); END IF;
    IF (SELECT count(*) FROM knowledge_contexts) <> ${EXPECTED_ROWS}
    THEN RAISE EXCEPTION 'second apply changed the row count to %', (SELECT count(*) FROM knowledge_contexts); END IF;"

  # --- rollback, then re-apply ----------------------------------------------
  if psql_file "${db}" "${MIGRATION_DOWN}" 2>"${WORKDIR}/downlog"; then
    s_pass "(15a) ROLLBACK applied without error"
  else
    s_fail "(15a) ROLLBACK ERRORED :: $(grep -m1 -E 'ERROR' "${WORKDIR}/downlog" | head -c 200 || true)"
  fi

  assert_sql "${db}" "(15b) ROLLBACK: table gone, both FK columns gone" "
    IF (SELECT count(*) FROM information_schema.tables WHERE table_name='knowledge_contexts') <> 0
      THEN RAISE EXCEPTION 'knowledge_contexts survived the rollback'; END IF;
    IF (SELECT count(*) FROM information_schema.columns
        WHERE table_name IN ('channels','widgets') AND column_name='knowledge_context_id') <> 0
      THEN RAISE EXCEPTION 'FK columns survived the rollback'; END IF;"

  if psql_file "${db}" "${mig}" 2>"${WORKDIR}/miglog3"; then
    s_pass "(16a) RE-APPLY after rollback succeeded"
  else
    s_fail "(16a) RE-APPLY after rollback ERRORED :: $(grep -m1 -E 'ERROR' "${WORKDIR}/miglog3" | head -c 200 || true)"
  fi

  assert_sql "${db}" "(16b) RE-APPLY: the same ${EXPECTED_ROWS} rows and the same linkage land again" "
    IF (SELECT count(*) FROM knowledge_contexts) <> ${EXPECTED_ROWS}
      THEN RAISE EXCEPTION 'row count after re-apply = %', (SELECT count(*) FROM knowledge_contexts); END IF;
    IF (SELECT knowledge_context_id FROM channels WHERE id='${CH1}')
       IS DISTINCT FROM (SELECT knowledge_context_id FROM channels WHERE id='${CH2}')
      THEN RAISE EXCEPTION 'CH1/CH2 collision not re-collapsed after re-apply'; END IF;
    IF (SELECT knowledge_context_id FROM widgets WHERE id='${W4}')
       IS DISTINCT FROM (SELECT knowledge_context_id FROM channels WHERE id='${CH1}')
      THEN RAISE EXCEPTION 'W4 cross-entity collision not re-resolved after re-apply'; END IF;
    IF (SELECT count(*) FROM widgets w JOIN channels c ON w.channel_id=c.id
        WHERE w.knowledge_context_id IS DISTINCT FROM c.knowledge_context_id) <> 0
      THEN RAISE EXCEPTION 'channel-bound widget rule broken after re-apply'; END IF;
    IF (SELECT kc.context_id FROM knowledge_contexts kc JOIN widgets w ON w.knowledge_context_id=kc.id WHERE w.id='${W8}')
       <> '${W8}' THEN RAISE EXCEPTION 'W8 empty-slug rule broken after re-apply'; END IF;
    IF (SELECT count(*) FROM channels c JOIN knowledge_contexts kc ON kc.id=c.knowledge_context_id
        WHERE c.qdrant_collection_name IS DISTINCT FROM
          'cc-' || regexp_replace(kc.user_id::text,'[^a-zA-Z0-9]','-','g') || '-' ||
          regexp_replace(kc.context_id,'[^a-zA-Z0-9]','-','g') || '-default') <> 0
      THEN RAISE EXCEPTION 'name reproduction broken after re-apply'; END IF;"

  [ "${SUITE_FAILURES}" -eq 0 ]
}

# ---------------------------------------------------------------------------
# 4. --self-test — MUTATION MODE.
#
#    A validation that cannot fail proves nothing. Six deliberately broken copies of
#    014 are each run through the FULL seeded suite; each MUST be rejected. If any
#    mutant still PASSES, the harness is blind — and the correct response is to
#    STRENGTHEN THE HARNESS, never to weaken the migration.
# ---------------------------------------------------------------------------
mutate() {
  local kind="$1" out="$2"
  case "${kind}" in
    M1) # strip ON CONFLICT from (2a) — the FIRST occurrence (the channels insert)
        awk '{ if ($0 ~ /^ON CONFLICT \(user_id, context_id\) DO NOTHING;$/ && !d) { print ";"; d=1; next } print }' \
          "${MIGRATION}" > "${out}" ;;
    M2) # strip ON CONFLICT from (2d) — the SECOND occurrence (the standalone-widget insert)
        awk '{ if ($0 ~ /^ON CONFLICT \(user_id, context_id\) DO NOTHING;$/) { n++; if (n==2) { print ";"; next } } print }' \
          "${MIGRATION}" > "${out}" ;;
    M3) # reorder: run (2d)/(2e) BEFORE (2c), and drop the `channel_id IS NULL` guard,
        # so channel-bound widgets mint rows of their own instead of sharing their channel's.
        awk '
          /^UPDATE widgets w$/ {
            l1=$0
            if ((getline l2) > 0) {
              if (l2 ~ /SET knowledge_context_id = c\.knowledge_context_id/) {
                buf = l1 "\n" l2
                while ((getline l) > 0) { buf = buf "\n" l; if (l ~ /;[ \t]*$/) break }
                stmt2c = buf
                next
              }
              print l1; print l2; next
            }
            print l1; next
          }
          /^WHERE w\.channel_id IS NULL$/ { print "WHERE true"; next }
          { print }
          END { print ""; print stmt2c }
        ' "${MIGRATION}" > "${out}" ;;
    M4) # empty-string slug: NULLIF removed, so '' no longer falls through to the id
        sed "s/COALESCE(NULLIF(w\.slug, ''), w\.id::text)/COALESCE(w.slug, w.id::text)/g" \
          "${MIGRATION}" > "${out}" ;;
    M5) # D-07 violation: rewrite standalone widgets' collection names. NOTE this UPDATE
        # is UNALIASED — the alias-requiring form of the grep gate would MISS it.
        { cat "${MIGRATION}"
          echo "UPDATE widgets SET qdrant_collection_name = 'cc-'||user_id||'-'||id||'-default' WHERE channel_id IS NULL;"
        } > "${out}" ;;
    M6) # strip the idempotency guards from ALL FOUR statements (2b, 2c, 2d, 2e).
        # Three of the four guard lines END WITH A SEMICOLON and one does not, so a naive
        # `grep -v '...IS NULL$'` strips only the bare one — whose removal is a semantic
        # NO-OP (ON CONFLICT DO NOTHING absorbs it), and the mutation goes UNCAUGHT while
        # looking like it worked. (That is not hypothetical: the first version of this
        # mutation did exactly that, and --self-test reported M6 as BLIND.) A
        # semicolon-terminated guard must be replaced by a bare ';' to keep the statement
        # syntactically whole; a bare guard is simply deleted.
        awk '
          /^[ \t]+AND [cw]\.knowledge_context_id IS NULL;$/ { print ";"; next }
          /^[ \t]+AND [cw]\.knowledge_context_id IS NULL$/  { next }
          { print }
        ' "${MIGRATION}" > "${out}"
        # Fail loudly if the anchors ever drift again: all four guards must be gone.
        if [ "$(grep -cE '^[[:space:]]+AND [cw]\.knowledge_context_id IS NULL;?$' "${out}" || true)" != "0" ]; then
          die "mutation M6 did not strip every idempotency guard — the anchor has drifted and the \
self-test would be vacuous. Fix the mutation."
        fi ;;
    *)  die "unknown mutation ${kind}" ;;
  esac
  # A mutation that changed nothing would silently "prove" a caught bug it never made.
  if cmp -s "${MIGRATION}" "${out}"; then
    die "mutation ${kind} produced an IDENTICAL file — the sed/awk anchor has drifted. \
The self-test would be vacuous. Fix the mutation."
  fi
}

if [ "${SELF_TEST}" -eq 1 ]; then
  echo
  echo "=== --self-test: MUTATION MODE (each broken migration MUST be rejected) ==="
  echo

  # W-3: the D-07 grep gate must not require a table alias. M5's UPDATE is unaliased.
  M5F="${WORKDIR}/M5.sql"
  mutate M5 "${M5F}"
  OLD_HITS=$(grep -cE 'UPDATE (channels|widgets)[[:space:]]+[a-z]+[[:space:]]+SET[[:space:]]+(context_id|qdrant_collection_name)' "${M5F}" || true)
  NEW_HITS=$(grep -cE 'UPDATE +(channels|widgets)( +[a-z]+)? +SET +(context_id|qdrant_collection_name)' "${M5F}" || true)
  if [ "${OLD_HITS}" = "0" ] && [ "${NEW_HITS}" -ge 1 ]; then
    pass "GREP GATE (W-3): the alias-REQUIRING regex MISSES M5's unaliased UPDATE (${OLD_HITS} hits); the alias-OPTIONAL regex CATCHES it (${NEW_HITS} hits)"
  else
    fail "GREP GATE (W-3): expected old=0 new>=1, got old=${OLD_HITS} new=${NEW_HITS}"
  fi
  # And the real migration must be clean under the CORRECTED gate.
  REAL_HITS=$(grep -cE 'UPDATE +(channels|widgets)( +[a-z]+)? +SET +(context_id|qdrant_collection_name)' "${MIGRATION}" || true)
  [ "${REAL_HITS}" = "0" ] \
    && pass "GREP GATE: 014 itself issues ZERO UPDATEs against context_id / qdrant_collection_name (D-07)" \
    || fail "GREP GATE: 014 issues ${REAL_HITS} forbidden UPDATE(s)"
  echo

  SUITE_QUIET=1
  i=0
  for M in M1 M2 M3 M4 M5 M6; do
    i=$((i + 1))
    MF="${WORKDIR}/${M}.sql"
    mutate "${M}" "${MF}"
    if run_seeded_suite "mut${i}" "${MF}"; then
      fail "${M}: NOT CAUGHT — the mutated migration PASSED the full suite. The harness is BLIND here. \
STRENGTHEN THE HARNESS; do not weaken the migration."
    else
      pass "${M}: caught — ${SUITE_FAILURES} assertion(s) failed:${SUITE_FAILED_LABELS}"
    fi
  done
  SUITE_QUIET=0

  echo
  if [ "${FAILURES}" -eq 0 ]; then
    echo "=== SELF-TEST PASSED — all 6 mutations rejected; the harness can fail ==="
    exit 0
  fi
  echo "=== SELF-TEST FAILED: ${FAILURES} problem(s) ==="
  exit 1
fi

# ---------------------------------------------------------------------------
# 5. THE THREE SCHEMA ORDERS.
# ---------------------------------------------------------------------------
dump_schema() {
  local db="$1" out="$2"
  psql_scalar "${db}" "COPY (
    SELECT table_name || '|' || column_name || '|' || data_type || '|'
           || COALESCE(character_maximum_length::text,'-') || '|' || is_nullable
    FROM information_schema.columns
    WHERE table_name IN ('channels','widgets','knowledge_contexts')
    ORDER BY table_name, column_name
  ) TO STDOUT;" > "${out}"
}

psql_scalar postgres "CREATE DATABASE fresh;" >/dev/null
psql_file fresh "${INIT_CURRENT}"
dump_schema fresh "${WORKDIR}/schema.fresh"
pass "ORDER A (fresh init.sql): loaded"

psql_scalar postgres "CREATE DATABASE upgraded;" >/dev/null
psql_file upgraded "${KC2_INIT}"
psql_file upgraded "${MIGRATION}"
dump_schema upgraded "${WORKDIR}/schema.upgraded"
pass "ORDER B (KC-2 baseline init.sql + 014): applied"

psql_scalar postgres "CREATE DATABASE chained;" >/dev/null
psql_file chained "${PRE_INIT}"
psql_file chained "${MIGRATION_013}"
psql_file chained "${MIGRATION}"
dump_schema chained "${WORKDIR}/schema.chained"
pass "ORDER C (pre-013 init.sql + 013 + 014): applied — THE REAL PRODUCTION PATH"

# Belt and braces FIRST: a diff of three equally-broken schemas would otherwise be
# empty and pass for the wrong reason.
for db in fresh upgraded chained; do
  n=$(psql_scalar "${db}" "SELECT count(*) FROM information_schema.tables WHERE table_name='knowledge_contexts';")
  [ "${n}" = "1" ] && pass "${db}: knowledge_contexts table exists" \
                   || fail "${db}: knowledge_contexts table MISSING"
  n=$(psql_scalar "${db}" "SELECT count(*) FROM information_schema.columns
      WHERE table_name IN ('channels','widgets') AND column_name='knowledge_context_id';")
  [ "${n}" = "2" ] && pass "${db}: both knowledge_context_id FK columns present" \
                   || fail "${db}: expected 2 FK columns, found ${n}"
done

if diff -u "${WORKDIR}/schema.fresh" "${WORKDIR}/schema.upgraded" > "${WORKDIR}/d.ab"; then
  pass "CONVERGENCE A==B: fresh init.sql and (KC-2 init.sql + 014) are schema-identical"
else
  fail "CONVERGENCE A==B: schema differs"; cat "${WORKDIR}/d.ab"
fi
if diff -u "${WORKDIR}/schema.fresh" "${WORKDIR}/schema.chained" > "${WORKDIR}/d.ac"; then
  pass "CONVERGENCE A==C: fresh init.sql and (pre-013 + 013 + 014) are schema-identical"
else
  fail "CONVERGENCE A==C: schema differs"; cat "${WORKDIR}/d.ac"
fi

# Constraint shape, in all three.
for db in fresh upgraded chained; do
  n=$(psql_scalar "${db}" "SELECT count(*) FROM pg_indexes
      WHERE tablename='knowledge_contexts' AND indexdef ILIKE '%UNIQUE%'
        AND indexdef ILIKE '%(user_id, context_id)%';")
  [ "${n}" = "1" ] && pass "${db}: UNIQUE (user_id, context_id) present — uniqueness is on the PAIR" \
                   || fail "${db}: UNIQUE (user_id, context_id) MISSING (found ${n})"

  n=$(psql_scalar "${db}" "SELECT count(*) FROM information_schema.columns
      WHERE table_name IN ('channels','widgets') AND column_name='knowledge_context_id'
        AND is_nullable='YES';")
  [ "${n}" = "2" ] && pass "${db}: both FK columns are NULLABLE (rollout requires it)" \
                   || fail "${db}: expected 2 nullable FK columns, found ${n}"

  n=$(psql_scalar "${db}" "SELECT count(*) FROM pg_constraint con
      JOIN pg_class rel ON rel.oid = con.conrelid
      WHERE con.contype='f' AND con.confdeltype='n'
        AND rel.relname IN ('channels','widgets')
        AND con.conname LIKE '%knowledge_context%';")
  [ "${n}" = "2" ] && pass "${db}: both FKs are ON DELETE SET NULL (confdeltype='n') — never CASCADE" \
                   || fail "${db}: expected 2 SET NULL FKs, found ${n}"
done

# ---------------------------------------------------------------------------
# 6. THE SEEDED SUITE.
# ---------------------------------------------------------------------------
echo
echo "--- seeded backfill suite (pre-013 -> seed -> 013 -> snapshot -> 014) ---"
run_seeded_suite seeded "${MIGRATION}" || true
FAILURES=$((FAILURES + SUITE_FAILURES))

echo
echo "PROD ANALOGUE — predicted effect at the operator's deploy gate (24-PROD-DRYRUN.md):"
echo "  * exactly 4 knowledge_contexts rows created (2 users x 2 folder slugs; both own a 'claude' folder)"
echo "  * 4 channels linked, 0 widgets linked (prod has 0 widgets)"
echo "  * 0 collection names changed; 0 rows touched in folders; 0 in chat_sessions"

# ---------------------------------------------------------------------------
# 7. Summary
# ---------------------------------------------------------------------------
echo
if [ "${FAILURES}" -eq 0 ]; then
  echo "=== ALL CHECKS PASSED — 014 validated across THREE orders (incl. the real prod path) ==="
  echo "=== Run with --self-test to prove the harness is capable of failing.               ==="
  exit 0
fi
echo "=== ${FAILURES} CHECK(S) FAILED ==="
exit 1
