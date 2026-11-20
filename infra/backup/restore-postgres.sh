#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

fail() { printf 'Restore failed: %s\n' "$1" >&2; exit 1; }

for required in BACKUP_AGE_IDENTITY_FILE RESTORE_PGHOST RESTORE_PGDATABASE RESTORE_PGUSER RESTORE_PGPASSWORD RESTORE_CONFIRM_TARGET BACKUP_SSH_TARGET BACKUP_REMOTE_DIRECTORY BACKUP_SSH_IDENTITY_FILE BACKUP_SSH_KNOWN_HOSTS_FILE; do
  [[ -n "${!required:-}" ]] || fail "required configuration is missing ($required)."
done
[[ -r "$BACKUP_AGE_IDENTITY_FILE" && -r "$BACKUP_SSH_IDENTITY_FILE" && -r "$BACKUP_SSH_KNOWN_HOSTS_FILE" ]] || fail "a configured identity file is unavailable."
[[ "$RESTORE_CONFIRM_TARGET" == "$RESTORE_PGDATABASE" ]] || fail "RESTORE_CONFIRM_TARGET must exactly match RESTORE_PGDATABASE."
[[ "$RESTORE_PGDATABASE" =~ ^[A-Za-z0-9_]+_(restore|drill)$ ]] || fail "restore destination names must end in _restore or _drill."
[[ "$BACKUP_REMOTE_DIRECTORY" =~ ^/[A-Za-z0-9._/-]+$ && "/$BACKUP_REMOTE_DIRECTORY/" != *"/../"* ]] || fail "the remote directory is invalid."
[[ "$BACKUP_SSH_TARGET" =~ ^([A-Za-z0-9._-]+@)?[A-Za-z0-9.-]+$ ]] || fail "the SSH target is invalid."
port="${BACKUP_SSH_PORT:-22}"
[[ "$port" =~ ^[0-9]{1,5}$ ]] && ((port >= 1 && port <= 65535)) || fail "the SSH port is invalid."
backup_name="${1:-}"
[[ "$backup_name" =~ ^auray-[0-9]{8}T[0-9]{6}Z\.dump\.age$ ]] || fail "supply one exact Auray backup filename."

ssh_args=(-p "$port" -i "$BACKUP_SSH_IDENTITY_FILE" -o BatchMode=yes -o IdentitiesOnly=yes \
  -o StrictHostKeyChecking=yes -o "UserKnownHostsFile=$BACKUP_SSH_KNOWN_HOSTS_FILE")
printf -v ssh_command '%q ' ssh "${ssh_args[@]}"
temporary_file="$(mktemp "${TMPDIR:-/tmp}/auray-restore.XXXXXX")" || fail "could not create a restricted encrypted temporary file."
cleanup() { local status=$?; trap - EXIT; rm -f -- "$temporary_file"; exit "$status"; }
trap cleanup EXIT

remote_path="$BACKUP_REMOTE_DIRECTORY/$backup_name"
[[ "$remote_path" =~ ^/[A-Za-z0-9._/-]+$ ]] || fail "the backup path is invalid."
if ! rsync --archive --protect-args -e "$ssh_command" -- \
  "$BACKUP_SSH_TARGET:$remote_path" "$temporary_file" >/dev/null 2>&1; then
  fail "the encrypted artifact could not be downloaded."
fi
[[ -s "$temporary_file" ]] || fail "the encrypted artifact is empty."
header="$(head -c 21 -- "$temporary_file" 2>/dev/null || true)"
[[ "$header" == age-encryption.org/v1 ]] || fail "the artifact does not have the age file header."

export PGHOST="$RESTORE_PGHOST"
export PGPORT="${RESTORE_PGPORT:-5432}"
export PGDATABASE="$RESTORE_PGDATABASE"
export PGUSER="$RESTORE_PGUSER"
export PGPASSWORD="$RESTORE_PGPASSWORD"
export PGSSLMODE="${RESTORE_PGSSLMODE:-prefer}"
[[ "$PGPORT" =~ ^[0-9]{1,5}$ ]] && ((PGPORT >= 1 && PGPORT <= 65535)) || fail "the restore port is invalid."

if ! psql -X -v ON_ERROR_STOP=1 -Atqc \
  "SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE c.relkind IN ('r','p','v','m','S','f') AND n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg_toast%';" \
  >/dev/null 2>&1; then
  fail "the destination PostgreSQL connection is unavailable or cannot be inspected."
fi
object_count="$(psql -X -v ON_ERROR_STOP=1 -Atqc \
  "SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE c.relkind IN ('r','p','v','m','S','f') AND n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg_toast%';" \
  2>/dev/null || true)"
[[ "$object_count" == "0" ]] || fail "the destination database is not empty; no restore was attempted."

# Preflight age authentication and PostgreSQL custom format without creating a plaintext file.
if ! age --decrypt --identity "$BACKUP_AGE_IDENTITY_FILE" "$temporary_file" 2>/dev/null \
  | {
      list_status=0
      drain_status=0
      pg_restore --list >/dev/null 2>&1 || list_status=$?
      cat >/dev/null || drain_status=$?
      if ((list_status != 0)); then exit "$list_status"; fi
      exit "$drain_status"
    }; then
  fail "decryption or custom-format archive validation failed; destination remains untouched."
fi

start_epoch="$(date -u '+%s')"
if ! age --decrypt --identity "$BACKUP_AGE_IDENTITY_FILE" "$temporary_file" 2>/dev/null \
  | pg_restore --dbname "$RESTORE_PGDATABASE" --exit-on-error --single-transaction --no-owner --no-privileges >/dev/null 2>&1; then
  fail "the restore failed; the single-transaction restore rolled back when supported."
fi
end_epoch="$(date -u '+%s')"
restore_seconds=$((end_epoch - start_epoch))

printf '{"event":"auray_postgres_restore_succeeded","artifact":"%s","destinationDatabase":"%s","restoreSeconds":%d}\n' \
  "$backup_name" "$RESTORE_PGDATABASE" "$restore_seconds"
