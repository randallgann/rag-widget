#!/usr/bin/env bash
#
# validate-migration-017.sh — Docker validation for migration 017 (T2-P2, transcript cache).
#
# ##############################################################################
# # THIS SCRIPT NEVER TOUCHES A REAL DATABASE.                                 #
# #                                                                            #
# # It only ever talks to a DISPOSABLE postgres:15 container named             #
# # `migtest017`, which it creates and destroys itself. It reads no DB env      #
# # vars from the caller, opens no connection to the cluster, and runs no       #
# # kubectl. Migration 017 is applied to production ONLY by the api-service     #
# # init container, at the operator's deploy gate. Do not add a "convenience"  #
# # flag to point this at a real DB.                                            #
# ##############################################################################
#
# What it proves:
#   0. The baseline init.sql is genuinely the previous release (has ingest_jobs and
#      videos.transcript_cache_id from 015, lacks the transcript_cache table).
#   1. Schema convergence (columns, constraints, indexes of videos and transcript_cache)
#      across:
#        A  fresh working-tree init.sql
#        B  main init.sql + 017 (psql)
#        R  main init.sql + the COMPILED runner (dist/database/migrate.js) — the
#           init-container path. A second runner pass is a no-op.
#      and the harness can tell schemas apart (A differs from the bare baseline).
#   2. Shape (rulings R5, R7): UNIQUE (youtube_id, quality, language); nullable
#      track_language beside the key; the quality, source and
#      status CHECKs reject bad values; source accepts NULL; a duplicate key is rejected
#      while the same video under the other quality is accepted; fk_videos_transcript_cache
#      exists and ON DELETE SET NULL clears videos.transcript_cache_id.
#   3. The pre-FK UPDATE nulls a planted dangling videos.transcript_cache_id (otherwise the
#      FK could not be added), and touches nothing else.
#   4. Idempotency: re-applying 017 to a seeded database errors on nothing and physically
#      rewrites ZERO rows (xmin witnesses).
#   5. Rollback: 017.down restores the main schema exactly and keeps the stamped ids;
#      re-applying afterwards cleans those now-dangling ids and converges on A again.
#
# Usage:
#   npm run build                                  # emits dist/database/migrate.js
#   bash scripts/validate-migration-017.sh

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MIG017="${REPO_ROOT}/database/migrations/017_transcript_cache.sql"
MIG017_DOWN="${REPO_ROOT}/database/migrations/017_transcript_cache.down.sql"
INIT_CURRENT="${REPO_ROOT}/database/init.sql"
RUNNER_JS="${REPO_ROOT}/dist/database/migrate.js"

CONTAINER="migtest017"
WORKDIR="$(mktemp -d)"
FAILURES=0

U1='11111111-1111-1111-1111-111111111111'
CH1='c0000000-0000-0000-0000-0000000000c1'
V1='a0000000-0000-0000-0000-0000000000a1'
V2='a0000000-0000-0000-0000-0000000000a2'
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

# Columns, constraints and indexes of every table 017 touches, as sorted text.
dump_schema() {
  local db="$1" out="$2"
  psql_scalar "${db}" "COPY (
    SELECT 'col|' || table_name || '|' || column_name || '|' || data_type || '|'
           || COALESCE(character_maximum_length::text,'-') || '|' || is_nullable
           || '|' || COALESCE(column_default,'-')
    FROM information_schema.columns
    WHERE table_schema='public'
      AND table_name IN ('videos','transcript_cache')
    UNION ALL
    SELECT 'con|' || rel.relname || '|' || con.conname || '|' || pg_get_constraintdef(con.oid)
    FROM pg_constraint con JOIN pg_class rel ON rel.oid = con.conrelid
    WHERE rel.relname IN ('videos','transcript_cache')
    UNION ALL
    SELECT 'idx|' || tablename || '|' || indexname || '|' || indexdef
    FROM pg_indexes
    WHERE schemaname='public'
      AND tablename IN ('videos','transcript_cache')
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
for f in "${MIG017}" "${MIG017_DOWN}" "${INIT_CURRENT}"; do
  [ -f "${f}" ] || die "missing ${f}"
done
command -v docker >/dev/null 2>&1 || die "docker is required"
docker ps >/dev/null 2>&1 || die "docker daemon is not running (open -a Docker)"
[ -f "${RUNNER_JS}" ] || die "missing ${RUNNER_JS} — run 'npm run build' first"

BASE_INIT="${WORKDIR}/init.main.sql"
git -C "${REPO_ROOT}" show main:database/init.sql > "${BASE_INIT}" 2>/dev/null \
  || die "cannot read main:database/init.sql — order B would be meaningless. Refusing to run."
grep -qi "CREATE TABLE IF NOT EXISTS ingest_jobs" "${BASE_INIT}" && grep -qi "transcript_cache_id" "${BASE_INIT}" \
  || die "baseline is the WRONG ERA — it lacks 015 (ingest_jobs / videos.transcript_cache_id). Refusing to run."
if grep -qi "transcript_cache (" "${BASE_INIT}"; then
  die "baseline is CONTAMINATED — main:init.sql already creates transcript_cache, so order B would be a \
second copy of order A (a FALSE PASS). Refusing to run."
fi
pass "baseline main:database/init.sql is the previous release (HAS 015, NO transcript_cache table)"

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
# 2. Convergence: A (fresh) == B (main + 017) == R (main + compiled runner)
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
psql_file upgraded "${MIG017}"
dump_schema upgraded "${WORKDIR}/schema.upgraded"
pass "ORDER B (main init.sql + 017): applied"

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
grep -q "017" "${WORKDIR}/runner1.log" \
  && pass "ORDER R: runner log lists 017 as applied" \
  || fail "ORDER R: runner log does not mention 017"
[ "$(psql_scalar runner "SELECT count(*) FROM schema_migrations WHERE version='017';")" = "1" ] \
  && pass "ORDER R: schema_migrations records 017" \
  || fail "ORDER R: schema_migrations has no 017 row"
dump_schema runner "${WORKDIR}/schema.runner"
psql_scalar runner "COPY (SELECT version, name, applied_at FROM schema_migrations ORDER BY version) TO STDOUT;" > "${WORKDIR}/sm1"
if run_runner runner > "${WORKDIR}/runner2.log" 2>&1 && grep -q "up to date" "${WORKDIR}/runner2.log"; then
  pass "ORDER R: second runner pass reports 'up to date'"
else
  fail "ORDER R: second runner pass did not report up to date"; tail -20 "${WORKDIR}/runner2.log"
fi
psql_scalar runner "COPY (SELECT version, name, applied_at FROM schema_migrations ORDER BY version) TO STDOUT;" > "${WORKDIR}/sm2"
compare "ORDER R: schema_migrations unchanged by the second pass" "${WORKDIR}/sm1" "${WORKDIR}/sm2"

compare "CONVERGENCE A==B: fresh init.sql and (main init.sql + 017) are schema-identical" \
  "${WORKDIR}/schema.fresh" "${WORKDIR}/schema.upgraded"
compare "CONVERGENCE A==R: fresh init.sql and (main init.sql + compiled runner) are schema-identical" \
  "${WORKDIR}/schema.fresh" "${WORKDIR}/schema.runner"
if diff -q "${WORKDIR}/schema.base" "${WORKDIR}/schema.fresh" >/dev/null; then
  fail "HARNESS: fresh schema is identical to the bare baseline — the dump cannot see 017"
else
  pass "HARNESS: the dump distinguishes the baseline from A ($(diff "${WORKDIR}/schema.base" "${WORKDIR}/schema.fresh" | grep -c '^>') new lines)"
fi

# ---------------------------------------------------------------------------
# 3. Shape (R5): key, CHECKs, nullable source, FK with ON DELETE SET NULL
# ---------------------------------------------------------------------------
[ "$(psql_scalar fresh "SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname='transcript_cache_unique_key';")" \
  = "UNIQUE (youtube_id, quality, language)" ] \
  && pass "UNIQUE transcript_cache_unique_key is (youtube_id, quality, language)" \
  || fail "UNIQUE key is not (youtube_id, quality, language)"
fkdef=$(psql_scalar fresh "SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname='fk_videos_transcript_cache';")
[ "${fkdef}" = "FOREIGN KEY (transcript_cache_id) REFERENCES transcript_cache(id) ON DELETE SET NULL" ] \
  && pass "FK fk_videos_transcript_cache: ${fkdef}" \
  || fail "FK fk_videos_transcript_cache is '${fkdef}'"
[ "$(psql_scalar fresh "SELECT data_type || '|' || character_maximum_length || '|' || is_nullable FROM information_schema.columns WHERE table_name='transcript_cache' AND column_name='track_language';")" \
  = "character varying|16|YES" ] \
  && pass "track_language VARCHAR(16) NULL exists (R7: the actual track language, separate from the key)" \
  || fail "track_language column missing or wrong shape"
[ "$(psql_scalar fresh "SELECT column_default FROM information_schema.columns WHERE table_name='transcript_cache' AND column_name='id';")" \
  = "$(psql_scalar fresh "SELECT column_default FROM information_schema.columns WHERE table_name='ingest_jobs' AND column_name='id';")" ] \
  && pass "transcript_cache.id default matches ingest_jobs.id (uuid_generate_v4())" \
  || fail "transcript_cache.id default differs from ingest_jobs.id"

psql_db fresh >/dev/null <<SQL
INSERT INTO users (id, email, name, auth0_id) VALUES ('${U1}', 'u1@example.com', 'User One', 'auth0|u1');
INSERT INTO channels (id, name, user_id) VALUES ('${CH1}', 'CH1', '${U1}');
INSERT INTO videos (id, youtube_id, title, channel_id) VALUES ('${V1}', 'dQw4w9WgXcQ', 'V1', '${CH1}');
SQL
expect_ok    fresh "source accepts NULL (a processing row: source unknown until completion)" \
  "INSERT INTO transcript_cache (youtube_id, quality, language) VALUES ('dQw4w9WgXcQ', 'standard', 'en');"
[ "$(psql_scalar fresh "SELECT status || '/' || COALESCE(source,'NULL') FROM transcript_cache WHERE youtube_id='dQw4w9WgXcQ';")" = "processing/NULL" ] \
  && pass "defaults: status='processing', source NULL" || fail "defaults are not processing/NULL"
expect_error fresh "UNIQUE rejects a duplicate (youtube_id, quality, language)" \
  "INSERT INTO transcript_cache (youtube_id, quality, language) VALUES ('dQw4w9WgXcQ', 'standard', 'en');"
expect_ok    fresh "R7: completing a requested-en row with track_language en-us keeps its key" \
  "UPDATE transcript_cache SET status='completed', source='captions', track_language='en-us' WHERE youtube_id='dQw4w9WgXcQ' AND quality='standard' AND language='en';"
[ "$(psql_scalar fresh "SELECT language || '/' || track_language FROM transcript_cache WHERE youtube_id='dQw4w9WgXcQ' AND quality='standard' AND language='en';")" = "en/en-us" ] \
  && pass "R7: key language stays 'en', track_language records 'en-us'" || fail "R7: key/track language not as expected"
expect_ok    fresh "the same video under the other quality is a different key" \
  "INSERT INTO transcript_cache (youtube_id, quality, language, source, status) VALUES ('dQw4w9WgXcQ', 'whisper', 'en', 'whisper', 'completed');"
expect_ok    fresh "the same video and quality in another language is a different key" \
  "INSERT INTO transcript_cache (youtube_id, quality, language) VALUES ('dQw4w9WgXcQ', 'standard', 'es');"
expect_error fresh "CHECK rejects quality='premium'" \
  "INSERT INTO transcript_cache (youtube_id, quality, language) VALUES ('x1', 'premium', 'en');"
expect_error fresh "CHECK rejects source='human'" \
  "INSERT INTO transcript_cache (youtube_id, quality, language, source) VALUES ('x2', 'standard', 'en', 'human');"
expect_error fresh "CHECK rejects status='queued'" \
  "INSERT INTO transcript_cache (youtube_id, quality, language, status) VALUES ('x3', 'standard', 'en', 'queued');"
expect_error fresh "NOT NULL: quality is required" \
  "INSERT INTO transcript_cache (youtube_id, language) VALUES ('x4', 'en');"
expect_error fresh "FK rejects a videos.transcript_cache_id that matches no cache row" \
  "UPDATE videos SET transcript_cache_id = '${DANGLING}' WHERE id = '${V1}';"
expect_ok    fresh "FK accepts a real cache row id" \
  "UPDATE videos SET transcript_cache_id = (SELECT id FROM transcript_cache WHERE quality='whisper') WHERE id = '${V1}';"
psql_scalar fresh "DELETE FROM transcript_cache WHERE quality='whisper';" >/dev/null
[ "$(psql_scalar fresh "SELECT COALESCE(transcript_cache_id::text,'NULL') FROM videos WHERE id='${V1}';")" = "NULL" ] \
  && pass "ON DELETE SET NULL: deleting the cache row nulled videos.transcript_cache_id" \
  || fail "ON DELETE SET NULL did not null videos.transcript_cache_id"

# ---------------------------------------------------------------------------
# 4. Seeded upgrade: dangling-id cleanup, idempotent re-apply
# ---------------------------------------------------------------------------
new_db seeded
psql_file seeded "${BASE_INIT}"
psql_db seeded >/dev/null <<SQL
INSERT INTO users (id, email, name, auth0_id) VALUES ('${U1}', 'u1@example.com', 'User One', 'auth0|u1');
INSERT INTO channels (id, name, user_id) VALUES ('${CH1}', 'CH1', '${U1}');
INSERT INTO videos (id, youtube_id, title, channel_id, transcript_cache_id) VALUES ('${V1}', 'dQw4w9WgXcQ', 'V1', '${CH1}', '${DANGLING}');
INSERT INTO videos (id, youtube_id, title, channel_id) VALUES ('${V2}', 'aaaaaaaaaaa', 'V2', '${CH1}');
SQL
[ "$(psql_scalar seeded "SELECT count(*) FROM videos WHERE transcript_cache_id='${DANGLING}';")" = "1" ] \
  && pass "SEED SANITY: a dangling transcript_cache_id is planted (no FK before 017)" \
  || die "SEED SANITY: the dangling id was not planted — the cleanup assertion would be vacuous"
psql_scalar seeded "CREATE TABLE _w_v2 AS SELECT xmin::text AS x FROM videos WHERE id='${V2}';" >/dev/null
if psql_file seeded "${MIG017}" 2>"${WORKDIR}/up1"; then
  pass "seeded: 017 applied over a dangling id (the FK could be added)"
else
  fail "seeded: 017 FAILED :: $(grep -m1 ERROR "${WORKDIR}/up1" || true)"
fi
[ "$(psql_scalar seeded "SELECT COALESCE(transcript_cache_id::text,'NULL') FROM videos WHERE id='${V1}';")" = "NULL" ] \
  && pass "CLEANUP: the pre-FK UPDATE nulled the dangling transcript_cache_id" \
  || fail "CLEANUP: the dangling id survived"
[ "$(psql_scalar seeded "SELECT count(*) FROM videos v JOIN _w_v2 w ON true WHERE v.id='${V2}' AND v.xmin::text<>w.x;")" = "0" ] \
  && pass "CLEANUP: a video with no cache id was not rewritten" || fail "CLEANUP rewrote an unrelated video"
psql_scalar seeded "DROP TABLE _w_v2;" >/dev/null

psql_db seeded >/dev/null <<SQL
INSERT INTO transcript_cache (youtube_id, quality, language, source, status, gcs_path)
  VALUES ('dQw4w9WgXcQ', 'standard', 'en', 'captions', 'completed', 'gs://b/transcript-cache/dQw4w9WgXcQ/standard-en.json');
UPDATE videos SET transcript_cache_id = (SELECT id FROM transcript_cache LIMIT 1), transcript_source = 'captions', language = 'en' WHERE id = '${V1}';
CREATE TABLE _w_videos AS SELECT id, xmin::text AS x FROM videos;
CREATE TABLE _w_tc     AS SELECT id, xmin::text AS x FROM transcript_cache;
SQL
if psql_file seeded "${MIG017}" 2>"${WORKDIR}/re1"; then
  pass "IDEMPOTENCY: 017 re-applied without error"
else
  fail "IDEMPOTENCY: re-apply ERRORED :: $(grep -m1 ERROR "${WORKDIR}/re1" || true)"
fi
rewritten=$(psql_scalar seeded "SELECT
    (SELECT count(*) FROM videos v JOIN _w_videos w ON w.id=v.id WHERE v.xmin::text<>w.x) +
    (SELECT count(*) FROM transcript_cache t JOIN _w_tc w ON w.id=t.id WHERE t.xmin::text<>w.x);")
[ "${rewritten}" = "0" ] && pass "IDEMPOTENCY: re-apply physically rewrote ZERO rows (xmin witnesses)" \
                         || fail "IDEMPOTENCY: re-apply rewrote ${rewritten} row(s)"
psql_scalar seeded "DROP TABLE _w_videos, _w_tc;" >/dev/null
dump_schema seeded "${WORKDIR}/schema.seeded"
compare "CONVERGENCE A==seeded: after re-apply the seeded DB still matches fresh init.sql" \
  "${WORKDIR}/schema.fresh" "${WORKDIR}/schema.seeded"

# ---------------------------------------------------------------------------
# 5. Rollback restores main's schema; re-apply cleans stamped ids and converges on A
# ---------------------------------------------------------------------------
stamped=$(psql_scalar seeded "SELECT transcript_cache_id FROM videos WHERE id='${V1}';")
if psql_file seeded "${MIG017_DOWN}" 2>"${WORKDIR}/dn1"; then
  pass "ROLLBACK: 017.down applied without error"
else
  fail "ROLLBACK ERRORED :: $(grep -m1 ERROR "${WORKDIR}/dn1" || true)"
fi
dump_schema seeded "${WORKDIR}/schema.down"
compare "ROLLBACK: schema after 017.down == main init.sql schema" \
  "${WORKDIR}/schema.base" "${WORKDIR}/schema.down"
[ "$(psql_scalar seeded "SELECT transcript_cache_id FROM videos WHERE id='${V1}';")" = "${stamped}" ] \
  && pass "ROLLBACK: the stamped videos.transcript_cache_id value is left in place" \
  || fail "ROLLBACK changed videos.transcript_cache_id"
if psql_file seeded "${MIG017}" 2>"${WORKDIR}/up2"; then
  pass "RE-APPLY after rollback: 017 applied although the stamped id now dangles"
else
  fail "RE-APPLY after rollback FAILED :: $(grep -m1 ERROR "${WORKDIR}/up2" || true)"
fi
[ "$(psql_scalar seeded "SELECT COALESCE(transcript_cache_id::text,'NULL') FROM videos WHERE id='${V1}';")" = "NULL" ] \
  && pass "RE-APPLY after rollback: the dangling stamped id was nulled before the FK" \
  || fail "RE-APPLY after rollback: the dangling id survived"
dump_schema seeded "${WORKDIR}/schema.reup"
compare "RE-APPLY after rollback: schema == fresh init.sql again" \
  "${WORKDIR}/schema.fresh" "${WORKDIR}/schema.reup"

echo
if [ "${FAILURES}" -eq 0 ]; then
  echo "=== ALL CHECKS PASSED — 017 validated: fresh, main+psql, main+compiled runner, shape, cleanup, rollback ==="
  exit 0
fi
echo "=== ${FAILURES} CHECK(S) FAILED ==="
exit 1
