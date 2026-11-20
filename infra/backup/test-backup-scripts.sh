#!/usr/bin/env bash
set -Eeuo pipefail

readonly SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
readonly BACKUP_SCRIPT="$SCRIPT_DIR/backup-postgres.sh"
readonly TEST_DIR="$(mktemp -d "${TMPDIR:-/tmp}/auray-backup-test.XXXXXX")"
readonly MOCK_BIN="$TEST_DIR/bin"
readonly REMOTE_DIR="${BACKUP_TEST_REMOTE_DIRECTORY:-$TEST_DIR/remote}"
readonly REAL_AGE="$(command -v age || true)"
readonly REAL_AGE_KEYGEN="$(command -v age-keygen || true)"
readonly TEST_IDENTITY="${BACKUP_TEST_IDENTITY_FILE:-$TEST_DIR/test.agekey}"

cleanup() { rm -rf -- "$TEST_DIR"; }
trap cleanup EXIT

fail() { printf 'FAIL: %s\n' "$1" >&2; exit 1; }
pass() { printf 'PASS: %s\n' "$1"; }
[[ -n "$REAL_AGE" && -n "$REAL_AGE_KEYGEN" ]] || fail "age and age-keygen are required for the backup script tests."
mkdir -m 700 -p -- "$MOCK_BIN" "$REMOTE_DIR"
touch "$TEST_DIR/compose.yml" "$TEST_DIR/compose.env" "$TEST_DIR/ssh_identity" "$TEST_DIR/known_hosts"
chmod 600 "$TEST_DIR/ssh_identity"
if [[ -z "${BACKUP_TEST_IDENTITY_FILE:-}" ]]; then
  "$REAL_AGE_KEYGEN" -o "$TEST_IDENTITY" >/dev/null 2>&1
  chmod 600 "$TEST_IDENTITY"
fi
[[ -r "$TEST_IDENTITY" ]] || fail "the test age identity is unavailable."
recipient="$("$REAL_AGE_KEYGEN" -y "$TEST_IDENTITY" 2>/dev/null)"

cat >"$MOCK_BIN/docker" <<'MOCK'
#!/usr/bin/env bash
set -u
if [[ -n "${FAKE_DUMP_EXIT:-}" ]]; then
  printf '%s' "${FAKE_DUMP_CONTENT:-interrupted synthetic dump}"
  exit "$FAKE_DUMP_EXIT"
fi
if [[ "${FAKE_DUMP_CONNECT_FAIL:-0}" == 1 ]]; then
  printf 'synthetic connection failure\n' >&2
  exit 2
fi
if [[ -n "${FAKE_DUMP_HOST:-}" ]]; then
  export PGPASSWORD="${FAKE_DUMP_PASSWORD:?}"
  exec pg_dump --format=custom --no-owner --host "$FAKE_DUMP_HOST" --port "${FAKE_DUMP_PORT:-5432}" \
    --username "${FAKE_DUMP_USER:?}" --dbname "${FAKE_DUMP_DATABASE:?}"
fi
printf '%s' "${FAKE_DUMP_CONTENT:-synthetic pg_dump fixture}"
MOCK

cat >"$MOCK_BIN/ssh" <<'MOCK'
#!/usr/bin/env bash
set -Eeuo pipefail
if [[ "${FAKE_SSH_FAIL:-0}" == 1 ]]; then exit 255; fi
while (($#)); do
  case "$1" in
    -p|-i|-o) shift 2 ;;
    -*) shift ;;
    *) break ;;
  esac
done
[[ $# -ge 2 ]] || exit 2
shift
exec bash -c "$1"
MOCK

cat >"$MOCK_BIN/rsync" <<'MOCK'
#!/usr/bin/env bash
set -Eeuo pipefail
while (($#)); do
  if [[ "$1" == -- ]]; then shift; break; fi
  if [[ "$1" == -e ]]; then shift 2; else shift; fi
done
[[ $# -eq 2 ]] || exit 2
source_path="$1"
destination_path="$2"
if [[ "$source_path" == *:* ]]; then
  if [[ "${FAKE_SSH_FAIL:-0}" == 1 ]]; then exit 255; fi
  source_path="${source_path#*:}"
  cp -- "$source_path" "$destination_path"
else
  destination_path="${destination_path#*:}"
  if [[ "${FAKE_RSYNC_FAIL:-0}" == 1 ]]; then
    head -c 17 -- "$source_path" >"$destination_path"
    exit 23
  fi
  cp -- "$source_path" "$destination_path"
fi
MOCK

cat >"$MOCK_BIN/psql" <<'MOCK'
#!/usr/bin/env bash
set -Eeuo pipefail
if [[ "${FAKE_PSQL_FAIL:-0}" == 1 ]]; then
  printf 'synthetic destination connection failure\n' >&2
  exit 2
fi
printf '%s\n' "${FAKE_PSQL_OBJECT_COUNT:-0}"
MOCK

cat >"$MOCK_BIN/pg_restore" <<'MOCK'
#!/usr/bin/env bash
set -Eeuo pipefail
cat >/dev/null
if [[ "${FAKE_RESTORE_FAIL:-0}" == 1 && " $* " != *" --list "* ]]; then
  printf 'synthetic restore permission failure\n' >&2
  exit 1
fi
MOCK

chmod 700 "$MOCK_BIN"/*
export PATH="$MOCK_BIN:$PATH"
export AURAY_COMPOSE_FILE="$TEST_DIR/compose.yml"
export AURAY_COMPOSE_ENV_FILE="$TEST_DIR/compose.env"
export BACKUP_AGE_RECIPIENT="$recipient"
export BACKUP_SSH_TARGET="backup@example.invalid"
export BACKUP_REMOTE_DIRECTORY="$REMOTE_DIR"
export BACKUP_SSH_IDENTITY_FILE="$TEST_DIR/ssh_identity"
export BACKUP_SSH_KNOWN_HOSTS_FILE="$TEST_DIR/known_hosts"

if ! "$BACKUP_SCRIPT" >"$TEST_DIR/success.log" 2>&1; then
  cat "$TEST_DIR/success.log" >&2
  fail "a valid encrypted backup did not complete."
fi
artifact="$(find "$REMOTE_DIR" -maxdepth 1 -type f -name 'auray-????????T??????Z.dump.age' -print -quit)"
[[ -n "$artifact" && -s "$artifact" ]] || fail "successful backup did not publish a nonempty encrypted artifact."
if [[ -n "${BACKUP_TEST_KEEP_ARTIFACT:-}" ]]; then
  [[ ! -e "$BACKUP_TEST_KEEP_ARTIFACT" ]] || fail "the requested encrypted artifact output already exists."
  cp -- "$artifact" "$BACKUP_TEST_KEEP_ARTIFACT"
  chmod 600 "$BACKUP_TEST_KEEP_ARTIFACT"
fi
[[ "$(head -c 21 -- "$artifact")" == age-encryption.org/v1 ]] || fail "published artifact does not use the age format."
if [[ -n "${FAKE_DUMP_HOST:-}" ]]; then
  "$REAL_AGE" --decrypt --identity "$TEST_IDENTITY" "$artifact" | pg_restore --list >/dev/null \
    || fail "encrypted backup did not contain a valid PostgreSQL custom-format archive."
else
  decrypted="$("$REAL_AGE" --decrypt --identity "$TEST_IDENTITY" "$artifact")"
  [[ "$decrypted" == "synthetic pg_dump fixture" ]] || fail "age round-trip did not preserve the synthetic dump stream."
fi
[[ "$(stat -c '%a' -- "$artifact")" == 600 ]] || fail "published artifact permissions are not owner-only."
pass "encrypted output, format, permissions and decryption"

export BACKUP_AGE_IDENTITY_FILE="$TEST_IDENTITY"
export RESTORE_PGHOST=127.0.0.1
export RESTORE_PGPORT=5432
export RESTORE_PGDATABASE=auray_test_restore
export RESTORE_PGUSER=auray_restore_operator
export RESTORE_PGPASSWORD=cod414-test-database-password
export RESTORE_CONFIRM_TARGET=auray_test_restore
restore_script="$SCRIPT_DIR/restore-postgres.sh"
backup_name="$(basename -- "$artifact")"
if ! "$restore_script" "$backup_name" >"$TEST_DIR/restore-success.log" 2>&1; then
  cat "$TEST_DIR/restore-success.log" >&2
  fail "a valid encrypted artifact did not pass restore preflight and restore."
fi
grep -q '"event":"auray_postgres_restore_succeeded"' "$TEST_DIR/restore-success.log" \
  || fail "successful restore did not report its result."
pass "restore preflight and separate-target confirmation"

"$REAL_AGE_KEYGEN" -o "$TEST_DIR/wrong.agekey" >/dev/null 2>&1
chmod 600 "$TEST_DIR/wrong.agekey"
export BACKUP_AGE_IDENTITY_FILE="$TEST_DIR/wrong.agekey"
if "$restore_script" "$backup_name" >"$TEST_DIR/wrong-identity.log" 2>&1; then fail "an invalid decryption identity returned success."; fi
if grep -q 'cod414-test-database-password' "$TEST_DIR/wrong-identity.log"; then fail "wrong-identity failure exposed a destination credential."; fi
export BACKUP_AGE_IDENTITY_FILE="$TEST_IDENTITY"
pass "invalid restore identity fails without credential output"

corrupted_name=auray-20000101T000000Z.dump.age
corrupted_artifact="$REMOTE_DIR/$corrupted_name"
cp -- "$artifact" "$corrupted_artifact"
printf 'x' | dd of="$corrupted_artifact" bs=1 seek=$(($(stat -c '%s' -- "$corrupted_artifact") - 1)) conv=notrunc status=none
if "$restore_script" "$corrupted_name" >"$TEST_DIR/corrupt-artifact.log" 2>&1; then fail "a corrupted encrypted artifact returned success."; fi
if grep -q 'cod414-test-database-password' "$TEST_DIR/corrupt-artifact.log"; then fail "corrupt-artifact failure exposed a destination credential."; fi
pass "corrupted encrypted artifact fails without credential output"

export FAKE_PSQL_FAIL=1
if "$restore_script" "$backup_name" >"$TEST_DIR/restore-database-unavailable.log" 2>&1; then fail "an unavailable restore database returned success."; fi
unset FAKE_PSQL_FAIL
pass "unavailable restore database fails closed"

export FAKE_PSQL_OBJECT_COUNT=1
if "$restore_script" "$backup_name" >"$TEST_DIR/restore-nonempty-target.log" 2>&1; then fail "a nonempty restore database was accepted."; fi
unset FAKE_PSQL_OBJECT_COUNT
pass "restore refuses a nonempty destination database"

export FAKE_RESTORE_FAIL=1
if "$restore_script" "$backup_name" >"$TEST_DIR/restore-permission-failure.log" 2>&1; then fail "a failed database restore returned success."; fi
unset FAKE_RESTORE_FAIL
if grep -q 'cod414-test-database-password' "$TEST_DIR/restore-permission-failure.log"; then fail "restore failure exposed a destination credential."; fi
pass "failed restore permission path is nonzero and credential-free"

export FAKE_SSH_FAIL=1
if "$restore_script" "$backup_name" >"$TEST_DIR/restore-destination-unavailable.log" 2>&1; then fail "an unavailable restore artifact destination returned success."; fi
unset FAKE_SSH_FAIL
pass "unavailable restore artifact destination fails closed"

if RESTORE_CONFIRM_TARGET=wrong "$restore_script" "$backup_name" >"$TEST_DIR/restore-confirm-target.log" 2>&1; then
  fail "a mismatched restore confirmation target returned success."
fi
pass "restore refuses an unconfirmed destination database"

unset BACKUP_AGE_RECIPIENT
if "$BACKUP_SCRIPT" >"$TEST_DIR/missing-recipient.log" 2>&1; then fail "missing recipient configuration returned success."; fi
if grep -Eq 'age1[0-9a-z]{20,}|AGE-SECRET-KEY|cod414.*password' "$TEST_DIR/missing-recipient.log"; then fail "missing-configuration error exposed credential material."; fi
export BACKUP_AGE_RECIPIENT="$recipient"
pass "missing recipient fails without credential output"

export FAKE_DUMP_EXIT=42
if "$BACKUP_SCRIPT" >"$TEST_DIR/interrupted-dump.log" 2>&1; then fail "failed pg_dump returned success."; fi
unset FAKE_DUMP_EXIT
[[ -z "$(find "$REMOTE_DIR" -maxdepth 1 -type f -name '.*.tmp.*' -print -quit)" ]] || fail "an interrupted upload left a remote partial artifact."
pass "interrupted dump is nonzero and does not publish"

export FAKE_DUMP_CONNECT_FAIL=1
if "$BACKUP_SCRIPT" >"$TEST_DIR/unavailable-postgres.log" 2>&1; then fail "unavailable PostgreSQL connection returned success."; fi
unset FAKE_DUMP_CONNECT_FAIL
pass "unavailable PostgreSQL connection is nonzero"

export FAKE_RSYNC_FAIL=1
if "$BACKUP_SCRIPT" >"$TEST_DIR/inaccessible-destination.log" 2>&1; then fail "failed upload returned success."; fi
unset FAKE_RSYNC_FAIL
[[ -z "$(find "$REMOTE_DIR" -maxdepth 1 -type f -name '.*.tmp.*' -print -quit)" ]] || fail "failed upload left a remote partial artifact."
pass "failed off-server upload is nonzero and partial file is removed"

export FAKE_SSH_FAIL=1
if "$BACKUP_SCRIPT" >"$TEST_DIR/unavailable-destination.log" 2>&1; then fail "unavailable destination returned success."; fi
unset FAKE_SSH_FAIL
pass "unavailable destination is nonzero"

cat >"$TEST_DIR/alert-hook" <<MOCK
#!/usr/bin/env bash
printf '%s %s\n' "\$1" "\$2" >"$TEST_DIR/alert-event"
if env | grep -q BACKUP_AGE_RECIPIENT; then exit 3; fi
MOCK
chmod 700 "$TEST_DIR/alert-hook"
export BACKUP_ALERT_COMMAND="$TEST_DIR/alert-hook"
export FAKE_SSH_FAIL=1
if "$BACKUP_SCRIPT" >"$TEST_DIR/alert-hook-test.log" 2>&1; then fail "destination failure returned success with the alert hook configured."; fi
unset FAKE_SSH_FAIL BACKUP_ALERT_COMMAND
grep -Eq '^auray_postgres_backup_failed [0-9]{8}T[0-9]{6}Z-[0-9]+$' "$TEST_DIR/alert-event" || fail "backup failure did not call the configured alert hook."
pass "configured failure hook receives a credential-free event"

# Seed 30 valid daily names so cleanup must preserve both seven daily and four weekly copies.
for days_ago in $(seq 1 30); do
  stamp="$(date -u -d "$days_ago days ago" '+%Y%m%dT%H%M%SZ')"
  : >"$REMOTE_DIR/auray-$stamp.dump.age"
done
# Artifact names have second precision; force this run into a new second so it
# cannot collide with the initial successful backup in fast CI environments.
sleep 1
if ! "$BACKUP_SCRIPT" >"$TEST_DIR/retention.log" 2>&1; then
  cat "$TEST_DIR/retention.log" >&2
  fail "backup with retention did not complete."
fi
retained="$(find "$REMOTE_DIR" -maxdepth 1 -type f -name 'auray-????????T??????Z.dump.age' | wc -l)"
((retained >= 7 && retained <= 11)) || fail "retention did not keep seven daily plus up to four weekly artifacts."
pass "retention keeps recent daily and weekly backups"

printf 'Backup script tests passed.\n'
