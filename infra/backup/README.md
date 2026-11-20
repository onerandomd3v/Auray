# Encrypted PostgreSQL backup and restore

This operator workflow uses PostgreSQL custom-format `pg_dump`, the approved `age` format, and an SSH/SFTP-compatible off-server filesystem. It does not add a backup SaaS provider or start automatically with the application stack. The systemd timer is a template only; do not install or enable it until the production destination, keys, monitoring and owner-approved recovery objectives are configured.

## Prerequisites

- Docker Compose v2 on the Auray VPS, with the production stack's private PostgreSQL service running.
- `age` and `age-keygen` from the official age distribution on the operator workstation. Keep the age private identity outside the VPS and backup destination. Only its public recipient belongs in `/etc/auray/backup.env`.
- `ssh`, `rsync`, GNU coreutils, GNU `find`, and GNU `date` on the VPS.
- A dedicated SSH/SFTP account and off-server directory. Configure the SSH private key and pinned `known_hosts` file on the VPS with owner-only permissions. The destination must be a separate failure domain from the VPS.
- `pg_restore` and `psql` on the restore operator host. Set destination connection values only in a protected shell/systemd credential source.

The backup script streams `pg_dump -Fc` directly into `age`; it never writes an unencrypted dump. It checks both pipeline exit codes, nonempty output, the age header, successful upload, remote SHA-256 equality and atomic publication. Uploads use a timestamped encrypted `.age` file and a hidden temporary name. A failed run exits non-zero and emits a credential-free JSON failure event to stderr/systemd journal.

## Configuration

Create `/etc/auray/backup.env` outside Git with mode `0600`, owned by root:

```sh
BACKUP_AGE_RECIPIENT=age1...
BACKUP_SSH_TARGET=auray-backup@backup-host.example
BACKUP_SSH_PORT=22
BACKUP_REMOTE_DIRECTORY=/srv/backup/auray/postgresql
BACKUP_SSH_IDENTITY_FILE=/etc/auray/backup_ed25519
BACKUP_SSH_KNOWN_HOSTS_FILE=/etc/auray/backup_known_hosts
AURAY_COMPOSE_FILE=/opt/auray/infra/compose.production.yml
AURAY_COMPOSE_ENV_FILE=/etc/auray/production.env
BACKUP_ALERT_COMMAND=/usr/local/sbin/auray-backup-alert
```

The remote account should be restricted to the backup directory and to file-transfer/retention commands where the host supports that policy. Pin its host key out of band. The remote filesystem must support atomic same-directory rename and checksum reads. The scripts accept only a restricted absolute remote path and a hostname/user target. Backup credentials and age private identities must not be placed in Compose, Git, process arguments, or logs.

## Local backup and retention policy

From the checked-out repository, with the settings above loaded in the process environment:

```sh
infra/backup/backup-postgres.sh
```

Retention keeps the latest seven valid timestamped daily artifacts plus the newest artifact from each of the four most recent ISO weeks. A weekly artifact may overlap the daily set. Only files matching `auray-YYYYMMDDTHHMMSSZ.dump.age` are eligible for cleanup; the current artifact is published before cleanup. Cleanup errors fail the job so monitoring can alert an operator. Review the remote directory and tested destination behavior before enabling this policy against any existing backups.

## Restore to a separate empty database

Copy `infra/backup/restore-postgres.sh` to the recovery operator workstation. Provide the SSH settings above, the private age identity, and these protected destination variables:

```sh
BACKUP_AGE_IDENTITY_FILE=/secure/keys/auray-test.agekey
RESTORE_PGHOST=127.0.0.1
RESTORE_PGPORT=55433
RESTORE_PGDATABASE=auray_restore
RESTORE_PGUSER=auray_restore_operator
RESTORE_PGPASSWORD=<provided-through-protected-environment>
RESTORE_CONFIRM_TARGET=auray_restore
RESTORE_PGSSLMODE=prefer
```

Create a second isolated PostgreSQL instance/database first. The destination name must end in `_restore` or `_drill`; `RESTORE_CONFIRM_TARGET` must exactly match it. The script refuses a nonempty database, downloads only a precisely named encrypted artifact, preflights age decryption and PostgreSQL custom format without creating plaintext on disk, and restores in one transaction. A failed restore reports non-zero. It never drops a database or cleans an existing schema. After restore, verify migrations, financial/order/policy/stock/audit/outbox counts and representative relations; then run an application read against the restored database. Record actual elapsed time and source/destination identifiers without recording credentials, private key data, or personal data.

## Daily schedule and COD-414 alert handoff

The checked-in `auray-postgres-backup.service` and `.timer` are templates. Install them only after replacing `/opt/auray` with the reviewed deployment checkout and configuring the external environment file and SSH credentials. Review the service privileges and Docker socket access with the deployment operator. To enable after production authorization:

```sh
sudo install -o root -g root -m 0644 infra/backup/auray-postgres-backup.service /etc/systemd/system/
sudo install -o root -g root -m 0644 infra/backup/auray-postgres-backup.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now auray-postgres-backup.timer
```

Do not run those activation commands during local validation or this PR. The service records `auray_postgres_backup_succeeded` or `auray_postgres_backup_failed` JSON events without secret fields and exits non-zero on all failures. COD-414 monitoring must alert on a failed service run and on absence of a successful event within 26 hours. The repository has no selected monitoring/notification receiver yet, so delivery of alerts remains a production integration requirement; systemd journal output alone is not proof that an operator was notified.

## Isolated local restore drill

`infra/compose.backup-drill.yml` starts two PostgreSQL 18 containers on an internal Docker network, with separate tmpfs data directories and no published database ports. Use synthetic credentials stored in a mode-0600 env file outside Git and outside the repository. Do not point this compose project at production data. A repeat drill should:

1. Start the two databases with a protected env file containing `BACKUP_DRILL_USER`, `BACKUP_DRILL_PASSWORD`, `BACKUP_DRILL_SOURCE_DB=auray_cod414_source`, and `BACKUP_DRILL_RESTORE_DB=auray_cod414_restore`:

   ```sh
   docker compose --env-file /secure/path/backup-drill.env -p auray-backup-drill -f infra/compose.backup-drill.yml up -d --wait
   ```

2. Apply the current checked-out `apps/api/drizzle` migrations to the source database using the migration image built for the same revision. Mount the checked-out migration directory read-only, use the internal `auray-backup-drill_drill` network, and pass the source `DATABASE_URL` through a protected environment file. Confirm the migration runner reports every current migration applied; do not reuse a stale migration image's bundled SQL.
3. Load `infra/backup/fixtures/synthetic-restore-drill.sql` into the source and run `verify-synthetic-restore.sql`. The fixture contains only synthetic orders and operational records.
4. Run `test-backup-scripts.sh` with `age` and `age-keygen` available. Its standard mode uses command shims for backup and restore failure paths, plus a real age encrypt/decrypt round trip. It covers missing recipient, interrupted dump, unavailable source/destination, invalid restore identity, corrupted artifact, empty-target confirmation, failed restore, credential-free alert invocation, and retention. For an actual database archive, set `FAKE_DUMP_HOST`, `FAKE_DUMP_PORT`, `FAKE_DUMP_USER`, `FAKE_DUMP_PASSWORD`, and `FAKE_DUMP_DATABASE` to the isolated source, and set `BACKUP_TEST_KEEP_ARTIFACT` to a protected path outside the repository. The harness uses real `pg_dump` and age while its SSH/rsync shims keep the encrypted artifact in a local temporary directory; this tests the workflow but does not prove off-server storage.
5. Restore the retained `.age` artifact with `restore-postgres.sh` into the separate empty restore database, using an age identity held outside the repository and the exact `RESTORE_CONFIRM_TARGET`. Run the verification SQL and an application read against the restored database. Compare source and destination synthetic counts and record artifact hash, database identities, tool versions, test results, and elapsed restore time.
6. Stop and remove only the named drill project after capturing evidence. Do not enable the systemd timer as part of this drill.

This local procedure validates archive integrity and application-level recovery. A separate-failure-domain backup host and delivered monitoring alert still require a production integration test.

## Production requirements still owned by COD-414 / COD-433

- Provision and independently verify a separate-failure-domain destination, SSH host identity, account restrictions, capacity, permissions, encryption recipient custody, and private-key recovery escrow.
- Agree the actual RPO/RTO with the owner; local drill duration is not an approved objective.
- Connect failure/staleness JSON events and systemd unit failures to the selected monitoring destination; test a delivered alert.
- Enable the timer only after production approval. Verify scheduled execution and seven-daily/four-weekly retention on the actual destination; a local run does not prove off-server resilience.
- Review whether R2 media needs an independent backup and define its recovery separately.
- Perform a production-like restore drill on an isolated replacement database before switching application configuration; retain rollback/old database access until application reads and business record checks pass.
