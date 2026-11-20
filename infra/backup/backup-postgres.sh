#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

readonly SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
readonly REPO_ROOT="$(cd -- "$SCRIPT_DIR/../.." && pwd)"
readonly COMPOSE_FILE="${AURAY_COMPOSE_FILE:-$REPO_ROOT/infra/compose.production.yml}"
readonly COMPOSE_ENV_FILE="${AURAY_COMPOSE_ENV_FILE:-$REPO_ROOT/infra/.env}"
readonly DB_SERVICE="${AURAY_POSTGRES_SERVICE:-postgres}"
readonly ALERT_UNIT="auray-postgres-backup.service"
readonly RUN_ID="$(date -u '+%Y%m%dT%H%M%SZ')-$$"
temporary_file=""
remote_temporary=""
ssh_args=()

remote() { ssh "${ssh_args[@]}" "$BACKUP_SSH_TARGET" "$1"; }

cleanup() {
  local status=$?
  trap - EXIT
  if [[ -n "$temporary_file" ]]; then rm -f -- "$temporary_file"; fi
  if ((status != 0)) && [[ -n "$remote_temporary" && ${#ssh_args[@]} -gt 0 ]]; then
    remote "rm -f -- '$remote_temporary'" >/dev/null 2>&1 || true
  fi
  if ((status != 0)); then
    printf '{"event":"auray_postgres_backup_failed","unit":"%s","runId":"%s","exitCode":%d}\n' \
      "$ALERT_UNIT" "$RUN_ID" "$status" >&2
    if [[ -n "${BACKUP_ALERT_COMMAND:-}" && "$BACKUP_ALERT_COMMAND" == /* && -x "$BACKUP_ALERT_COMMAND" ]]; then
      env -i PATH=/usr/bin:/bin "$BACKUP_ALERT_COMMAND" auray_postgres_backup_failed "$RUN_ID" >/dev/null 2>&1 || true
    fi
  fi
  exit "$status"
}
trap cleanup EXIT

fail() { printf 'Backup failed: %s\n' "$1" >&2; exit 1; }

for required in BACKUP_AGE_RECIPIENT BACKUP_SSH_TARGET BACKUP_REMOTE_DIRECTORY BACKUP_SSH_IDENTITY_FILE BACKUP_SSH_KNOWN_HOSTS_FILE; do
  [[ -n "${!required:-}" ]] || fail "required configuration is missing ($required)."
done
[[ -f "$COMPOSE_FILE" && -f "$COMPOSE_ENV_FILE" ]] || fail "the Compose file or protected environment file is unavailable."
[[ -r "$BACKUP_SSH_IDENTITY_FILE" && -r "$BACKUP_SSH_KNOWN_HOSTS_FILE" ]] || fail "the configured SSH credential or known-hosts file is unavailable."
[[ "$BACKUP_AGE_RECIPIENT" =~ ^age1[0-9a-z]+$ ]] || fail "the age recipient is invalid."
[[ "$BACKUP_SSH_TARGET" =~ ^([A-Za-z0-9._-]+@)?[A-Za-z0-9.-]+$ ]] || fail "the SSH target is invalid."
[[ "$BACKUP_REMOTE_DIRECTORY" =~ ^/[A-Za-z0-9._/-]+$ ]] || fail "the remote directory must be an absolute path with safe characters."
[[ "/$BACKUP_REMOTE_DIRECTORY/" != *"/../"* ]] || fail "the remote directory cannot traverse parent paths."

port="${BACKUP_SSH_PORT:-22}"
[[ "$port" =~ ^[0-9]{1,5}$ ]] && ((port >= 1 && port <= 65535)) || fail "the SSH port is invalid."
ssh_args=(-p "$port" -i "$BACKUP_SSH_IDENTITY_FILE" -o BatchMode=yes -o IdentitiesOnly=yes \
  -o StrictHostKeyChecking=yes -o "UserKnownHostsFile=$BACKUP_SSH_KNOWN_HOSTS_FILE")
printf -v ssh_command '%q ' ssh "${ssh_args[@]}"

timestamp="$(date -u '+%Y%m%dT%H%M%SZ')"
filename="auray-$timestamp.dump.age"
remote_final="$BACKUP_REMOTE_DIRECTORY/$filename"
remote_temporary="$BACKUP_REMOTE_DIRECTORY/.$filename.tmp.$RUN_ID"
[[ "$filename" =~ ^auray-[0-9]{8}T[0-9]{6}Z\.dump\.age$ ]] || fail "could not create a valid backup name."

identity_mode="$(stat -c '%a' -- "$BACKUP_SSH_IDENTITY_FILE" 2>/dev/null || true)"
[[ -n "$identity_mode" ]] || fail "could not inspect SSH identity permissions."
(( (8#$identity_mode & 077) == 0 )) || fail "the SSH identity must not be accessible to group or other users."

temporary_file="$(mktemp "${TMPDIR:-/tmp}/auray-backup.XXXXXX")" || fail "could not create a restricted temporary artifact."

# pipefail ensures a failed pg_dump cannot publish age's otherwise well-formed empty stream.
set +e
docker compose --env-file "$COMPOSE_ENV_FILE" -f "$COMPOSE_FILE" exec -T "$DB_SERVICE" \
  sh -ceu 'exec pg_dump -Fc -U "$POSTGRES_USER" -d "$POSTGRES_DB"' 2>/dev/null \
  | age --encrypt --recipient "$BACKUP_AGE_RECIPIENT" >"$temporary_file" 2>/dev/null
pipeline_status=("${PIPESTATUS[@]}")
set -e
if ((pipeline_status[0] != 0 || pipeline_status[1] != 0)); then
  fail "the database dump or age encryption failed (dump exit ${pipeline_status[0]}, age exit ${pipeline_status[1]}); no backup was published."
fi

[[ -s "$temporary_file" ]] || fail "the encrypted artifact is empty."
header="$(head -c 21 -- "$temporary_file" 2>/dev/null || true)"
[[ "$header" == age-encryption.org/v1 ]] || fail "the artifact does not have the age file header."
local_hash="$(sha256sum -- "$temporary_file" | awk '{print $1}')"
[[ "$local_hash" =~ ^[0-9a-f]{64}$ ]] || fail "could not calculate the encrypted artifact checksum."

remote_directory_q="'$BACKUP_REMOTE_DIRECTORY'"
remote_final_q="'$remote_final'"
remote_temporary_q="'$remote_temporary'"
remote "install -d -m 700 -- $remote_directory_q" >/dev/null 2>&1 || fail "could not reach or prepare the remote backup destination."
remote "test ! -e $remote_final_q" >/dev/null 2>&1 || fail "a backup with this timestamp already exists."

if ! rsync --archive --protect-args --chmod=F600 -e "$ssh_command" -- \
  "$temporary_file" "$BACKUP_SSH_TARGET:$remote_temporary" >/dev/null 2>&1; then
  fail "upload of the encrypted artifact failed."
fi

remote_hash_output="$(remote "sha256sum -- $remote_temporary_q" 2>/dev/null || true)"
remote_hash="${remote_hash_output%% *}"
[[ "$remote_hash" == "$local_hash" ]] || fail "the uploaded encrypted artifact failed its checksum check."
remote "test ! -e $remote_final_q && mv -- $remote_temporary_q $remote_final_q && chmod 600 $remote_final_q" \
  >/dev/null 2>&1 || fail "the encrypted artifact could not be atomically published remotely."
remote_temporary=""

mapfile -t remote_files < <(remote "find $remote_directory_q -maxdepth 1 -type f -name 'auray-????????T??????Z.dump.age' -printf '%f\\n'" 2>/dev/null || true)
(( ${#remote_files[@]} > 0 )) || fail "the remote backup directory could not be listed for retention."
valid_files=()
for candidate in "${remote_files[@]}"; do
  [[ "$candidate" =~ ^auray-([0-9]{8}T[0-9]{6}Z)\.dump\.age$ ]] || continue
  stamp="${BASH_REMATCH[1]}"
  date_value="${stamp:0:4}-${stamp:4:2}-${stamp:6:2}T${stamp:9:2}:${stamp:11:2}:${stamp:13:2}Z"
  parsed_date="$(date -u -d "$date_value" '+%Y%m%dT%H%M%SZ' 2>/dev/null || true)"
  [[ "$parsed_date" == "$stamp" ]] && valid_files+=("$candidate")
done
(( ${#valid_files[@]} > 0 )) || fail "no valid timestamped backup artifact was found remotely."
mapfile -t remote_files < <(printf '%s\n' "${valid_files[@]}" | LC_ALL=C sort -r)

declare -A keep=()
declare -A seen_weeks=()
weekly_count=0
for index in "${!remote_files[@]}"; do
  candidate="${remote_files[$index]}"
  [[ "$candidate" =~ ^auray-([0-9]{8}T[0-9]{6}Z)\.dump\.age$ ]] || fail "retention found an invalid artifact name."
  stamp="${BASH_REMATCH[1]}"
  date_value="${stamp:0:4}-${stamp:4:2}-${stamp:6:2}T${stamp:9:2}:${stamp:11:2}:${stamp:13:2}Z"
  parsed_date="$(date -u -d "$date_value" '+%Y%m%dT%H%M%SZ' 2>/dev/null || true)"
  [[ "$parsed_date" == "$stamp" ]] || fail "retention found an invalid artifact timestamp."
  if ((index < 7)); then keep["$candidate"]=1; fi
  week="$(date -u -d "$date_value" '+%G-%V')"
  if [[ -z "${seen_weeks[$week]+set}" ]]; then
    seen_weeks["$week"]=1
    if ((weekly_count < 4)); then keep["$candidate"]=1; ((weekly_count += 1)); fi
  fi
done

deletions=()
for candidate in "${remote_files[@]}"; do
  [[ "$candidate" =~ ^auray-[0-9]{8}T[0-9]{6}Z\.dump\.age$ ]] || continue
  if [[ -z "${keep[$candidate]+set}" ]]; then
    candidate_path="$BACKUP_REMOTE_DIRECTORY/$candidate"
    [[ "$candidate_path" =~ ^/[A-Za-z0-9._/-]+$ ]] || fail "retention found an unsafe artifact name."
    deletions+=("'$candidate_path'")
  fi
done
deleted_count="${#deletions[@]}"
if ((deleted_count > 0)); then
  remote "rm -- ${deletions[*]}" >/dev/null 2>&1 || fail "retention cleanup failed."
fi

printf '{"event":"auray_postgres_backup_succeeded","unit":"%s","runId":"%s","artifact":"%s","bytes":%s,"sha256":"%s","retentionDeleted":%d}\n' \
  "$ALERT_UNIT" "$RUN_ID" "$filename" "$(stat -c '%s' -- "$temporary_file")" "$local_hash" "$deleted_count"
