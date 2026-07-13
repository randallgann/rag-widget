#!/usr/bin/env bash
#
# validate-f04-queries.sh — THE INDEPENDENT ORACLE for F-04 (Phase 25 / KC-4).
#
# ##############################################################################
# # THIS SCRIPT NEVER TOUCHES A REAL DATABASE.                                 #
# #                                                                            #
# # It only ever talks to a DISPOSABLE postgres:15 container named `f04test`,  #
# # published on the distinctive port 55433, which it creates and destroys      #
# # itself. The connection parameters are HARD-CODED below from those two       #
# # values. It reads NO database env vars (it explicitly unsets DATABASE_URL    #
# # and overrides every DB_* var), opens no connection to the cluster, and runs #
# # no kubectl. Do not add a "convenience" flag to point this at a real DB.     #
# ##############################################################################
#
# WHY THIS EXISTS
# ───────────────
# Everything in tests/ for Phase 25 is a hand-written belief *about* Sequelize, executed against a
# hand-written fake *of* Sequelize (`tests/helpers/ownershipFixture.ts`). This repo's Jest suite has NO
# real-DB path anywhere — even tests/integration/ is mocked — so NOTHING INSIDE IT CAN FALSIFY THE FAKE.
# If the fake's `IN (NULL)` or `Op.or` semantics are subtly wrong, every suite is green and F-04 is still
# broken in production.
#
# So this script runs the REAL Sequelize models against a REAL (throwaway) Postgres, seeded with the
# Task-1 fixture, and OBSERVES what the buggy and the fixed queries actually return:
#
#   UA: buggy 2  ≠  fixed 4   (fixed set = {WA1, WA2, WA3, WA4})
#   UB: buggy 0  ≠  fixed 2   (fixed set = {WB1, WB2})
#   UC: buggy 1 === fixed 1   (the CONTROL — the fix changes nothing here)
#   an EMPTY channelId array matches ZERO rows          <- real Postgres, not a belief
#   the fixed query includes WA4 (user_id NULL)         <- the OR's channel arm, against real SQL
#
# 🔴 IF THIS DISAGREES WITH tests/helpers/ownershipFixture.ts, THE **FAKE** IS WRONG. Fix matchesWhere.
#
# Usage:
#   bash scripts/validate-f04-queries.sh              # validate
#   bash scripts/validate-f04-queries.sh --self-test  # mutation-test the harness (corrupted SEEDS)

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
INIT_SQL="${REPO_ROOT}/database/init.sql"

# --- HARD-CODED. The only database this script can reach. ---------------------
CONTAINER="f04test"
PGPORT_HOST="55433"
PGPASS="test"

WORKDIR="$(mktemp -d)"
ORACLE_TS="${REPO_ROOT}/scripts/.f04-oracle.generated.ts"   # generated + trap-removed; never committed

SELF_TEST=0
[ "${1:-}" = "--self-test" ] && SELF_TEST=1

FAILURES=0

# Seed identities.
UA='aaaaaaaa-0000-0000-0000-00000000000a'
UB='bbbbbbbb-0000-0000-0000-00000000000b'
UC='cccccccc-0000-0000-0000-00000000000c'
CH1='c0000000-0000-0000-0000-0000000000c1'
CH2='c0000000-0000-0000-0000-0000000000c2'
CH3='c0000000-0000-0000-0000-0000000000c3'
WA1='40000000-0000-0000-0000-0000000000a1'
WA2='40000000-0000-0000-0000-0000000000a2'
WA3='40000000-0000-0000-0000-0000000000a3'
WA4='40000000-0000-0000-0000-0000000000a4'   # user_id NULL, channel_id -> CH1. The legacy row.
WB1='40000000-0000-0000-0000-0000000000b1'
WB2='40000000-0000-0000-0000-0000000000b2'
WC1='40000000-0000-0000-0000-0000000000c1'

# EXACTLY what the seed inserts. The SEED SANITY gate hard-fails on anything else.
EXPECTED_SEED="3/3/7/5"   # users(mine)/channels/widgets/videos

cleanup() {
  docker rm -f "${CONTAINER}" >/dev/null 2>&1 || true
  rm -rf "${WORKDIR}"
  rm -f "${ORACLE_TS}"
}
trap cleanup EXIT

pass() { echo "PASS  $*"; }
fail() { echo "FAIL  $*"; FAILURES=$((FAILURES + 1)); }
die()  { echo "FATAL $*" >&2; exit 1; }

# Suite-scoped tally: in --self-test a corrupted seed is EXPECTED to fail, and it is the ABSENCE of
# failure that is the bug. So suite results go here, not straight into the global tally.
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

assert_eq() {
  local label="$1" expected="$2" actual="$3"
  if [ "${expected}" = "${actual}" ]; then
    s_pass "${label}  [${actual}]"
  else
    s_fail "${label} :: expected [${expected}], got [${actual}]"
  fi
}

psql_db()     { docker exec -i "${CONTAINER}" psql -U postgres -d "$1" -v ON_ERROR_STOP=1 -q; }
psql_file()   { psql_db "$1" < "$2" >/dev/null; }
psql_scalar() { docker exec -i "${CONTAINER}" psql -U postgres -d "$1" -v ON_ERROR_STOP=1 -tA -c "$2"; }

# ---------------------------------------------------------------------------
# 0. Preconditions
# ---------------------------------------------------------------------------
[ -f "${INIT_SQL}" ] || die "missing ${INIT_SQL}"
command -v docker >/dev/null 2>&1 || die "docker is required"

# ---------------------------------------------------------------------------
# 1. THE ORACLE PROGRAM — real Sequelize, the REAL models.
#
#    It imports src/db/models/{Channel,Widget} — the same classes the controllers use — so what it
#    measures is Sequelize's ACTUAL SQL, not a re-implementation of it.
# ---------------------------------------------------------------------------
cat > "${ORACLE_TS}" <<'TS'
/* GENERATED by scripts/validate-f04-queries.sh. Deleted on exit. Do not commit. */
import { Op } from 'sequelize';
import sequelize from '../src/config/db';
import Channel from '../src/db/models/Channel';
import Widget from '../src/db/models/Widget';

const USERS: Record<string, string> = {
  UA: process.env.F04_UA as string,
  UB: process.env.F04_UB as string,
  UC: process.env.F04_UC as string,
};

async function main() {
  const out: Record<string, unknown> = {};

  for (const [label, userId] of Object.entries(USERS)) {
    const channels = await Channel.findAll({ where: { userId }, attributes: ['id'] });
    const channelIds = channels.map((c) => c.id);

    // --- THE BUGGY QUERY, mechanism 1 (dashboardController): the length short-circuit.
    const buggyCount =
      channelIds.length > 0
        ? await Widget.count({ where: { channelId: channelIds } })
        : 0;

    // --- THE BUGGY QUERY, mechanism 2 (widgetController): NO short-circuit. `[]` goes straight into
    //     the query. THIS is where real Sequelize's empty-IN behavior is OBSERVED rather than assumed.
    const buggyNoShortCircuit = await Widget.findAll({
      where: { channelId: channelIds },
      attributes: ['id'],
    });

    // --- THE FIXED QUERY.
    const fixedWhere = { [Op.or]: [{ userId }, { channelId: channelIds }] };
    const fixedCount = await Widget.count({ where: fixedWhere });
    const fixedRows = await Widget.findAll({ where: fixedWhere, attributes: ['id'] });

    out[label] = {
      channelCount: channelIds.length,
      buggyCount,
      buggyNoShortCircuitCount: buggyNoShortCircuit.length,
      fixedCount,
      fixedIds: fixedRows.map((r) => r.id).sort(),
    };
  }

  console.log(JSON.stringify(out));
  await sequelize.close();
}

main().catch((e) => {
  console.error('ORACLE ERROR:', e && e.message ? e.message : e);
  process.exit(1);
});
TS

# ---------------------------------------------------------------------------
# 2. Disposable Postgres — hard-coded name and port.
# ---------------------------------------------------------------------------
docker rm -f "${CONTAINER}" >/dev/null 2>&1 || true
docker run -d --rm --name "${CONTAINER}" \
  -e POSTGRES_PASSWORD="${PGPASS}" -e POSTGRES_DB=ragwidget \
  -p "${PGPORT_HOST}:5432" \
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
# 3. THE SUITE — parameterised by (db, corruption). Both the real run and every self-test run
#    execute THE SAME assertions.
# ---------------------------------------------------------------------------
run_oracle_suite() {
  local db="$1" corruption="${2:-}"

  SUITE_FAILURES=0
  SUITE_FAILED_LABELS=""

  psql_scalar postgres "DROP DATABASE IF EXISTS ${db};" >/dev/null
  psql_scalar postgres "CREATE DATABASE ${db};" >/dev/null
  psql_file "${db}" "${INIT_SQL}"

  # The Task-1 fixture, as SQL.
  if ! psql_db "${db}" >/dev/null <<SQL
INSERT INTO users (id, email, name, auth0_id) VALUES
  ('${UA}', 'ua@example.com', 'User A', 'auth0|ua'),
  ('${UB}', 'ub@example.com', 'User B', 'auth0|ub'),
  ('${UC}', 'uc@example.com', 'User C', 'auth0|uc')
ON CONFLICT (id) DO NOTHING;

INSERT INTO channels (id, name, user_id, context_id) VALUES
  ('${CH1}', 'UC Berkeley AI', '${UA}', 'ai-news'),
  ('${CH2}', 'Claude',         '${UA}', 'claude'),
  ('${CH3}', 'UC Channel',     '${UC}', 'uc-ctx');

-- WA4 is the LEGACY ROW: user_id NULL, channel_id -> UA's channel. Reachable ONLY through the OR's
-- channel arm. It is why buggy(UA) is 2 and fixed(UA) is 4.
INSERT INTO widgets (id, name, channel_id, user_id, slug) VALUES
  ('${WA1}', 'WA1 channel-bound', '${CH1}', '${UA}', NULL),
  ('${WA2}', 'WA2 standalone',    NULL,     '${UA}', 'wa2-slug'),
  ('${WA3}', 'WA3 standalone',    NULL,     '${UA}', 'wa3-slug'),
  ('${WA4}', 'WA4 legacy',        '${CH1}', NULL,    NULL),
  ('${WB1}', 'WB1 standalone',    NULL,     '${UB}', 'wb1-slug'),
  ('${WB2}', 'WB2 standalone',    NULL,     '${UB}', 'wb2-slug'),
  ('${WC1}', 'WC1 channel-bound', '${CH3}', '${UC}', NULL);

INSERT INTO videos (id, channel_id, youtube_id, title) VALUES
  ('50000000-0000-0000-0000-000000000001', '${CH1}', 'yt-a1', 'V1'),
  ('50000000-0000-0000-0000-000000000002', '${CH1}', 'yt-a2', 'V2'),
  ('50000000-0000-0000-0000-000000000003', '${CH1}', 'yt-a3', 'V3'),
  ('50000000-0000-0000-0000-000000000004', '${CH2}', 'yt-b1', 'V4'),
  ('50000000-0000-0000-0000-000000000005', '${CH2}', 'yt-b2', 'V5');
SQL
  then
    s_fail "SEED: the seed script FAILED to apply — every assertion below would be vacuous"
    return 1
  fi

  # --- SEED SANITY GATE ------------------------------------------------------
  # THE MOST IMPORTANT CHECK IN THIS FILE. A harness asserting against an empty database is this
  # milestone's recurring defect. Refuse to continue unless the seed is EXACTLY what the assertions
  # assume. (In --self-test the corruption is applied AFTER this gate, deliberately.)
  local counts
  counts=$(psql_scalar "${db}" "SELECT
      (SELECT count(*) FROM users WHERE id IN ('${UA}','${UB}','${UC}')) || '/' ||
      (SELECT count(*) FROM channels) || '/' ||
      (SELECT count(*) FROM widgets) || '/' ||
      (SELECT count(*) FROM videos);")
  if [ "${counts}" = "${EXPECTED_SEED}" ]; then
    s_pass "SEED SANITY: ${EXPECTED_SEED} (users/channels/widgets/videos) — the assertions are non-vacuous"
  else
    s_fail "SEED SANITY: expected ${EXPECTED_SEED}, got ${counts} — the seed did not load as assumed, so \
every assertion below would be meaningless. Refusing to continue."
    return 1
  fi

  # --- the corrupted-seed mutation, if any (self-test only) ------------------
  if [ -n "${corruption}" ]; then
    psql_db "${db}" >/dev/null <<< "${corruption}"
  fi

  # --- RUN REAL SEQUELIZE ----------------------------------------------------
  # Hard-coded connection to the throwaway container. DATABASE_URL is unset so that a stray value in
  # the caller's environment cannot redirect this at anything real; every DB_* var is overridden.
  local result="${WORKDIR}/${db}.json"
  if ! (
    unset DATABASE_URL
    export DB_HOST=127.0.0.1
    export DB_PORT="${PGPORT_HOST}"
    export DB_USERNAME=postgres
    export DB_PASSWORD="${PGPASS}"
    export DB_NAME="${db}"
    export NODE_ENV=test
    export LOG_LEVEL=error
    export F04_UA="${UA}" F04_UB="${UB}" F04_UC="${UC}"
    cd "${REPO_ROOT}"
    npx ts-node --transpile-only "${ORACLE_TS}" > "${result}" 2>"${WORKDIR}/oracle.err"
  ); then
    s_fail "ORACLE: real Sequelize failed to run :: $(head -c 300 "${WORKDIR}/oracle.err" || true)"
    return 1
  fi

  jget() {
    node -e '
      const d = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
      const v = process.argv[2].split(".").reduce((a, k) => a[k], d);
      console.log(Array.isArray(v) ? v.slice().sort().join(",") : String(v));
    ' "${result}" "$1"
  }

  # --- THE ASSERTIONS. Real numbers, from real SQL. --------------------------
  assert_eq "UA: BUGGY count is 2 (only the channel-bound widgets)"          "2" "$(jget UA.buggyCount)"
  assert_eq "UA: FIXED count is 4 (standalone widgets included)"             "4" "$(jget UA.fixedCount)"
  assert_eq "UA: the fixed id set is exactly {WA1, WA2, WA3, WA4}" \
    "$(printf '%s\n' "${WA1}" "${WA2}" "${WA3}" "${WA4}" | sort | paste -sd, -)" "$(jget UA.fixedIds)"

  assert_eq "UB: BUGGY count is 0 (zero channels)"                           "0" "$(jget UB.buggyCount)"
  assert_eq "UB: FIXED count is 2 (its standalone widgets)"                  "2" "$(jget UB.fixedCount)"
  assert_eq "UB: the fixed id set is exactly {WB1, WB2}" \
    "$(printf '%s\n' "${WB1}" "${WB2}" | sort | paste -sd, -)"               "$(jget UB.fixedIds)"

  assert_eq "UC (CONTROL): BUGGY count is 1"                                 "1" "$(jget UC.buggyCount)"
  assert_eq "UC (CONTROL): FIXED count is 1 — the fix changes NOTHING here"  "1" "$(jget UC.fixedCount)"

  # 🔴 THE ONE THAT CANNOT BE FAKED. UB owns zero channels, so widgetController's query passes an EMPTY
  # array to Sequelize. If real Postgres returns anything but 0 rows here, `matchesWhere`'s empty-array
  # rule is WRONG and Task 1's ENTIRE SUITE IS FICTION — fix tests/helpers/ownershipFixture.ts, not this.
  assert_eq "EMPTY IN: an empty channelId array matches ZERO rows in REAL Postgres (IN (NULL))" \
    "0" "$(jget UB.buggyNoShortCircuitCount)"

  # The OR's channel arm, against real SQL: a userId-only "simplification" would drop WA4.
  local ua_ids
  ua_ids="$(jget UA.fixedIds)"
  if [[ ",${ua_ids}," == *",${WA4},"* ]]; then
    s_pass "LEGACY: the FIXED query includes WA4 (user_id NULL) — the OR's channel arm holds in real SQL"
  else
    s_fail "LEGACY: the FIXED query did NOT include WA4 (user_id NULL) — a userId-only query would \
silently drop every legacy widget"
  fi

  [ "${SUITE_FAILURES}" -eq 0 ]
}

# ---------------------------------------------------------------------------
# 4. --self-test — CORRUPTED-SEED MUTATION MODE.
#
#    A validation that cannot fail proves nothing. Each corrupted seed MUST be rejected. If a corrupted
#    seed still PASSES, the oracle is BLIND — and the correct response is to strengthen the oracle,
#    never to weaken the assertion.
# ---------------------------------------------------------------------------
if [ "${SELF_TEST}" -eq 1 ]; then
  echo
  echo "=== --self-test: CORRUPTED-SEED MODE (each corrupted seed MUST be rejected) ==="
  echo

  S1="DELETE FROM widgets WHERE id IN ('${WA2}','${WA3}');"
  S1_DESC="S1: UA has NO standalone widgets -> buggy(UA) === fixed(UA), so 'buggy 2 != fixed 4' must FAIL"

  S2="DELETE FROM videos WHERE channel_id IN ('${CH1}','${CH2}');
      UPDATE widgets SET channel_id = NULL WHERE channel_id IN ('${CH1}','${CH2}');
      DELETE FROM channels WHERE user_id = '${UA}';"
  S2_DESC="S2: UA has NO channels -> the channel-arm assertions must FAIL"

  S3="DELETE FROM widgets WHERE id = '${WA4}';"
  S3_DESC="S3: WA4 (user_id NULL) deleted -> the 'fixed query includes WA4' assertion must FAIL"

  SUITE_QUIET=1
  i=0
  for S in S1 S2 S3; do
    i=$((i + 1))
    desc_var="${S}_DESC"
    sql_var="${S}"
    if run_oracle_suite "f04mut${i}" "${!sql_var}"; then
      fail "${!desc_var}
      -> NOT CAUGHT: the corrupted seed PASSED the full suite. THE ORACLE IS BLIND HERE. \
Strengthen the oracle; do not weaken the assertions."
    else
      pass "${!desc_var}
      -> caught: ${SUITE_FAILURES} assertion(s) failed:${SUITE_FAILED_LABELS}"
    fi
  done
  SUITE_QUIET=0

  echo
  if [ "${FAILURES}" -eq 0 ]; then
    echo "=== SELF-TEST PASSED — all 3 corrupted seeds rejected; the oracle is capable of failing ==="
    exit 0
  fi
  echo "=== SELF-TEST FAILED: ${FAILURES} problem(s) ==="
  exit 1
fi

# ---------------------------------------------------------------------------
# 5. The real run.
# ---------------------------------------------------------------------------
echo
echo "--- F-04 oracle: REAL Sequelize models against a REAL (throwaway) Postgres ---"
run_oracle_suite f04 || true
FAILURES=$((FAILURES + SUITE_FAILURES))

echo
if [ "${FAILURES}" -eq 0 ]; then
  echo "=== ALL CHECKS PASSED ==="
  echo "  Real Postgres confirms: UA buggy 2 != fixed 4 | UB buggy 0 != fixed 2 | UC control 1 === 1"
  echo "  Real Postgres confirms: an empty channelId array matches ZERO rows (IN (NULL))."
  echo "  Real Postgres confirms: the fixed query includes the user_id-NULL legacy widget."
  echo "  => tests/helpers/ownershipFixture.ts's matchesWhere agrees with Sequelize."
  echo "=== Run with --self-test to prove the oracle is capable of failing. ==="
  exit 0
fi
echo "=== ${FAILURES} CHECK(S) FAILED ==="
echo "If an assertion here disagrees with tests/helpers/ownershipFixture.ts, THE FAKE IS WRONG."
exit 1
