# Production-like Docker deployment

This folder defines the pre-deployment Docker foundation for Auray. It does not deploy or configure a client VPS, live DNS, Cloudflare, provider accounts, or production data. The Compose file is also suitable for an isolated local smoke stack with placeholder hostnames and local-only TLS.

## Architecture and network boundaries

`compose.production.yml` runs five primary services:

| Service      | Image/runtime                                         | Network access              | Host ports                  |
| ------------ | ----------------------------------------------------- | --------------------------- | --------------------------- |
| `storefront` | Independent Next.js standalone image, Node 24         | `proxy`, `frontend`         | None                        |
| `admin`      | Independent Next.js standalone image, Node 24         | `frontend`, `admin-origin`  | None                        |
| `admin-proxy`| Minimal Node 24 address-signing reverse proxy         | `admin-ingress`, `admin-origin` | None                   |
| `api`        | Independent NestJS image with production dependencies | `proxy`, `frontend`, `data` | None                        |
| `postgres`   | PostgreSQL 18.7 with a named durable volume           | `data` only                 | None                        |
| `caddy`      | Caddy HTTPS reverse proxy                             | `proxy`, `admin-ingress`    | HTTPS only (443 by default) |

The `frontend` network is internal and lets the Next.js servers call `http://api:4000`. The browser API origin is baked into each Next image as `NEXT_PUBLIC_API_ORIGIN`; it must be the public `https://` API origin. The `data` network is internal and contains only PostgreSQL, API, and the opt-in migration job. Caddy and the browser never receive a PostgreSQL route. The three application services and database have health checks, restart policies, and Compose resource limits. No application or database port is published to the host.

The admin ingress path is Caddy → `admin-proxy` → admin. Caddy derives `{client_ip}` only after applying the configured Cloudflare trusted proxy list and overwrites `X-Auray-Client-Address`. The signer is reachable from Caddy only over the internal `admin-ingress` network and also verifies the TCP peer against Caddy's fixed address on that network; header values alone do not authenticate the caller. The `ADMIN_INGRESS_SUBNET` must not overlap another host network. The signer rejects missing, malformed, duplicate or conflicting address headers, replaces any supplied signature, and forwards to the admin container over internal `admin-origin`. The admin container is absent from Caddy's general `proxy` network; the signer is the only ingress hop that creates a proxy identity signature. The signer retains only these browser request headers: `Accept`, `Accept-Encoding`, `Accept-Language`, `Cache-Control`, `Content-Length`, `Content-Type`, `Cookie`, `If-Modified-Since`, `If-None-Match`, `Origin`, `Pragma`, `Range`, `Referer`, `User-Agent`, `Sec-Fetch-Dest`, `Sec-Fetch-Mode`, `Sec-Fetch-Site`, `Sec-Fetch-User` and `X-CSRF-Token`. It replaces `Host`, `X-Forwarded-Host` and `X-Forwarded-Proto` from `ADMIN_ORIGIN`; client-provided forwarding, proxy and Auray identity assertions are dropped. It retains `Origin`, cookies and `X-CSRF-Token` so the existing BFF checks continue to run. The signer and BFF share `ADMIN_TRUSTED_PROXY_HMAC_KEY`, a random canonical 32-byte base64url secret held in the private deployment environment. Do not put it in images, the Caddyfile, or source control. Rotate by deploying both consumers with the same new value in one controlled release, then remove the old value. The `admin-proxy` signer is a transport trust boundary, not an authorization layer; owner session, MFA, CSRF, origin and API checks remain in place.

The `migrate` service is an opt-in operational image target, not a long-running application. It is started only by an explicit `docker compose run` command. No API startup path applies migrations. The migration container has development tooling to run Drizzle, while the API runtime image contains only deployed production dependencies, compiled server and operation scripts, and checked-in SQL migration assets.

## Local production-like stack

Requirements: Docker Engine/Desktop with Compose v2, a shell, OpenSSL, and Node.js 24/pnpm 10.20.0 for the host-run test suites.

1. Copy `infra/.env.example` to `infra/.env`. Keep that file private. Keep the local private key outside Git.
2. Keep the local binding at `127.0.0.1:8443`. The example uses `.invalid` hostnames and loopback as the trusted proxy range; it is not a Cloudflare or production configuration.
3. Make a temporary certificate whose subject names match the three example hosts. For example, from the repository root with OpenSSL:

   ```sh
   mkdir -p infra/local-tls
   openssl req -x509 -newkey rsa:2048 -nodes -days 2 \
     -keyout infra/local-tls/origin.key -out infra/local-tls/origin.crt \
     -subj "/CN=shop.example.invalid" \
     -addext "subjectAltName=DNS:shop.example.invalid,DNS:admin.example.invalid,DNS:api.example.invalid"
   ```

   Set `CADDY_ORIGIN_CERT_PATH` and `CADDY_ORIGIN_KEY_PATH` in `infra/.env` to the absolute paths of these files. `curl -k` may be used for local-only TLS smoke checks because this temporary certificate is not publicly trusted. Never use `-k` or this certificate strategy for a production validation.

4. Generate distinct random 32-byte base64url keys for `ADMIN_BFF_KEYS` and `ADMIN_AUTH_ENCRYPTION_KEYS`. The BFF value is a JSON object such as `{"current":"<base64url-key>"}`. Set `ADMIN_AUTH_ENCRYPTION_ACTIVE_KEY_ID=current` to match the encryption keyring. Do not reuse these values outside the isolated local stack.
5. Change `POSTGRES_PASSWORD` and `DATABASE_URL` together. URL-encode reserved characters in the URL password. Keep the `postgres` hostname and port `5432` in `DATABASE_URL` for Compose; `127.0.0.1` is not the database address inside a container.
6. Validate configuration without printing interpolated secrets, then build and start the local stack:

   ```sh
   docker compose --env-file infra/.env -f infra/compose.production.yml config --quiet
   docker compose --env-file infra/.env -f infra/compose.production.yml build storefront admin api
   docker compose --env-file infra/.env -f infra/compose.production.yml up -d --wait
   docker compose --env-file infra/.env -f infra/compose.production.yml ps
   ```

7. Check HTTPS routing and service health. The local certificate is deliberately not trusted by the client:

   ```sh
   curl -k --resolve shop.example.invalid:8443:127.0.0.1 https://shop.example.invalid:8443/
   curl -k --resolve admin.example.invalid:8443:127.0.0.1 https://admin.example.invalid:8443/
   curl -k --resolve api.example.invalid:8443:127.0.0.1 https://api.example.invalid:8443/health
   curl -k --resolve api.example.invalid:8443:127.0.0.1 https://api.example.invalid:8443/ready
   ```

8. To stop the stack without deleting database or Caddy state, run `docker compose --env-file infra/.env -f infra/compose.production.yml down`. Do not add `--volumes`/`-v` when stopping or updating the stack.

### Isolated PostgreSQL integration tests

The API integration harness intentionally accepts only `localhost`, `127.0.0.1`, or `::1` and the database name `auray_test`. Use the separate test Compose project and the test-only override below. It publishes PostgreSQL on loopback only, in a separate named volume and network; the production Compose file remains unexposed.

```sh
docker compose -p auray-integration-test --env-file infra/.env \
  -f infra/compose.production.yml -f infra/compose.test.yml up -d --wait postgres
docker compose -p auray-integration-test --env-file infra/.env \
  -f infra/compose.production.yml -f infra/compose.test.yml exec -T postgres \
  sh -c 'createdb -U "$POSTGRES_USER" auray_test'
```

Set both `DATABASE_URL` and `AURAY_TEST_DATABASE_URL` in the host test process to this isolated project's `auray_test` database on `127.0.0.1:55432`. Then run `pnpm --filter @auray/api test`. The tests clear application tables in that dedicated test database. Stop the test project without removing its volume when finished; never use this override with a production project.

Run the three images independently from the repository root when debugging a build:

```sh
docker build -f apps/web/storefront/Dockerfile -t auray-storefront:local .
docker build -f apps/web/admin/Dockerfile -t auray-admin:local .
docker build -f apps/api/Dockerfile -t auray-api:local .
```

Each Next.js app has `output: "standalone"` and sets `outputFileTracingRoot` to the monorepo root so the workspace brand package is included in its trace. The runtime copies only the standalone server, traced production packages and static assets. The API builder compiles the NestJS application and operation scripts, deploys production-only dependencies, and includes the Drizzle migration SQL and metadata.

## Environment reference

`infra/.env.example` is the Compose input contract. Required values include:

- `STOREFRONT_HOST`, `ADMIN_HOST`, `API_HOST` and matching HTTPS `*_ORIGIN` values.
- `API_ORIGIN` for browser builds and the private `http://api:4000` origin used by server-side frontend requests.
- `POSTGRES_DB`, `POSTGRES_USER`, `POSTGRES_PASSWORD`, and `DATABASE_URL` using the private `postgres:5432` Compose address.
- `ADMIN_BFF_KEYS`, `ADMIN_AUTH_ENCRYPTION_KEYS`, and `ADMIN_AUTH_ENCRYPTION_ACTIVE_KEY_ID`. Use independently generated 32-byte base64url keys; plan key rotation and keep the previous key only during its documented rotation window.
- `CHECKOUT_CLIENT_IP_HMAC_KEYS` and `CHECKOUT_CLIENT_IP_HMAC_ACTIVE_KEY_ID`. Use a separate random 32-byte base64url keyring, shared by API and Storefront. Keep the active and optional previous key IDs synchronized during rotation.
- Bachs (`BACHS_ENVIRONMENT`, API key, webhook secret and refund fee-bearer selection), SendByte API/webhook/from values, and R2 endpoint, bucket and credentials when the associated provider feature is configured.
- R2 product media additionally uses `PRODUCT_MEDIA_PUBLIC_ORIGIN`, the exact HTTPS origin of its custom media domain (for example `https://media.<client-domain>`). Keep the R2 endpoint, bucket, access key and secret in the API runtime only; never prefix these values with `NEXT_PUBLIC_` or pass them to either web container.
- Caddy origin certificate/key paths and current `CADDY_TRUSTED_PROXY_CIDRS`.
- `HTTPS_BIND_ADDRESS` and `HTTPS_HOST_PORT`; production should bind port 443 on the intended VPS interface, while local checks should bind loopback on an unprivileged port.

The API validates `DATABASE_URL`, admin BFF keys, TOTP encryption keyring, exact HTTPS admin origin and the checkout IP-proof keyring at production startup. Compose's required-variable expressions also fail configuration when deployment-critical values are missing. Provider credentials may remain unset only while those provider features are deliberately not enabled; complete provider sandbox and account verification before launch. Do not put secrets in build arguments, image layers, the Caddyfile, source control, or CI logs.

## Caddy, Cloudflare and origin TLS

Caddy serves only the three configured HTTPS hostnames. It listens on container port 443; Compose publishes that port and does not publish port 80. The origin TLS key and certificate are mounted read-only from external host paths. Do not enable plaintext HTTP on the origin. The certificate must cover all three hostnames and be trusted by Cloudflare. A Cloudflare Origin CA certificate is appropriate when DNS records are proxied and Cloudflare SSL/TLS mode is **Full (strict)**. A publicly trusted certificate is also valid when its issuance and renewal process is configured and tested. The example does not enable ACME or weaken upstream certificate checks.

Configure Cloudflare DNS records for the storefront, admin and API to the VPS and proxy them through Cloudflare. Set Full (strict), enable the intended WAF/rate limiting, and restrict inbound VPS traffic to Cloudflare's current published IP ranges on TCP 443. Keep Caddy's `CADDY_TRUSTED_PROXY_CIDRS` in sync with the Cloudflare list and the host firewall. The API must not be reachable around Caddy from the public network.

Caddy accepts `CF-Connecting-IP` only from configured trusted proxy peers, derives `{client_ip}`, and replaces the inbound value on both Storefront and API routes. Storefront signs that derived address per checkout. The API verifies the fresh, request-bound signature before rate limiting and ignores caller-supplied `CF-Connecting-IP` and `X-Forwarded-For`. Requests without a valid proof use the socket peer bucket, and malformed proof requests are rejected after consuming that fallback bucket. Do not configure Express/Nest to trust arbitrary proxy headers. Cloudflare's IP ranges change: refresh both firewall and Caddy lists from Cloudflare's official IP ranges as an operational change. `CADDY_TRUSTED_PROXY_CIDRS` is passed into the container environment, so editing `infra/.env` and reloading Caddy alone keeps the container's old value. Recreate Caddy after updating the ranges, then inspect its active configuration through the local admin API to confirm the ranges Caddy loaded:

```sh
docker compose --env-file infra/.env -f infra/compose.production.yml \
  up -d --force-recreate --no-deps caddy
docker compose --env-file infra/.env -f infra/compose.production.yml \
  exec -T caddy wget -qO- http://127.0.0.1:2019/config/apps/http/servers
```

The Caddy admin API is bound inside the container and is not published to the host. Check the `trusted_proxies` entries in the returned active server configuration against Cloudflare's current ranges before considering the update complete.

Admin responses and API admin, guest-order, checkout and payment routes are marked `private, no-store`; private API responses also receive `no-referrer`. Caddy itself has no caching layer. Product media delivery through R2 is a separate public-media path.

### R2 product media setup (when the client domain is available)

Create a dedicated R2 bucket for public product images. Do not store private uploads or documents in this bucket: a bucket custom domain can expose every object in the bucket. Create an API token scoped to this bucket with only object read, write and delete permissions needed by the API. Configure `R2_ENDPOINT` as the account S3 endpoint, `R2_BUCKET`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, and `PRODUCT_MEDIA_PUBLIC_ORIGIN` as the custom-domain origin without a trailing slash. Pass these through the private API container environment only.

Attach the custom domain to the dedicated bucket and verify that only product images are present before enabling it. The API generates opaque keys below `products/<product UUID>/`; callers cannot submit object keys. Uploads use detected JPEG, PNG or WebP content types and `public, max-age=31536000, immutable`. Replacements always receive a new random key; update product metadata to the new URL, then remove the old image. Deletion first hides the row from catalogue responses and then removes the object. If R2 deletion fails, the row stays in `deleting` state and remains available for an idempotent retry from the owner media screen. Upload rows stay hidden until R2 and PostgreSQL both confirm completion. Failed or ambiguous uploads remain in `uploading` state for owner removal; do not race an uncertain provider write with a compensating delete. Unique URLs avoid stale replacement content; deletion may remain in browser/CDN caches until the advertised cache lifetime expires, so use Cloudflare URL purge where immediate edge invalidation is needed. A public custom domain and green tests do not verify the client's live R2 permissions or DNS; perform that check with an isolated sandbox object after domain/account access is available.

## Migrations and database operations

Migrations are reviewed, checked-in Drizzle SQL. The API never applies them at startup and the migration service is outside the default Compose profile. Before a planned release, review the SQL, verify a current backup, then run exactly one operator-controlled job:

```sh
docker compose --env-file infra/.env -f infra/compose.production.yml --profile operations run --rm migrate
```

Wait for successful completion before rolling out the API image. Do not scale migration jobs or run this command concurrently. For a release that changes the Admin/API settings contract, pause owner settings writes before either app changes revision and keep them paused while the services run mixed revisions. Deploy the compatible Admin and API image tags together, verify both services are healthy, and complete an owner settings save before reopening writes. Use forward fixes for deployed schema changes; do not blindly reverse commerce migrations. The command talks to PostgreSQL over the private `data` network.

The named `postgres_data` volume survives container replacement and normal `down`/`up` cycles. Do not delete it during image rollback. Database restore and schema compatibility must be planned independently from application image rollback.

## Health, restart, rollout and rollback

`storefront` and `admin` probe their local Next.js root routes. `api` probes `/ready`, which performs a bounded PostgreSQL query; `/health` is liveness only. PostgreSQL uses `pg_isready`. Caddy's health check runs `caddy validate` against the mounted Caddyfile and certificate/key files; it does not inspect Caddy's active in-memory configuration or the certificate currently served. Check `docker compose ps` and `docker compose logs --tail=100 <service>`; avoid logging `.env` contents or private customer/provider data.

After rotating an origin certificate, recreate Caddy and compare the certificate served directly by the VPS with the expected certificate for each hostname. Use the origin IP to bypass Cloudflare DNS and use SNI for each hostname:

```bash
set -euo pipefail
origin_cert=/path/to/caddy-origin.crt
vps_ip=203.0.113.10
expected_fingerprint="$(openssl x509 -in "$origin_cert" -noout -fingerprint -sha256)"

for host in shop.example.com admin.example.com api.example.com; do
  served_fingerprint="$(openssl s_client -connect "${vps_ip}:443" \
    -servername "$host" -showcerts </dev/null 2>/dev/null \
    | openssl x509 -noout -fingerprint -sha256)"
  if [[ "$served_fingerprint" != "$expected_fingerprint" ]]; then
    printf 'The origin is not serving the expected certificate for %s.\n' "$host" >&2
    exit 1
  fi
done
```

Replace the example hosts and IP with the deployment values. A matching fingerprint confirms that the expected leaf certificate is being served for every hostname; it does not verify Cloudflare DNS or Full (strict) behavior through Cloudflare.

Build and tag immutable images for the approved revision, run the migration job if required, and update affected services. For example: `docker compose ... up -d --no-deps storefront` after loading its new immutable image. Keep the prior image tags available. For Admin/API releases that change the settings contract, upgrade or roll back both images together; pause owner settings writes before the change and through any mixed-revision period, then verify an owner settings save before reopening writes. Do not roll back only one of those services. A database migration may require a forward fix or verified database restore; an application image rollback alone does not reverse schema changes.

Use `docker compose restart <service>` for a process restart. Use `docker compose logs --since=10m <service>` for recent diagnostics. Check container health, API `/ready`, disk and volume capacity, certificate expiry, DNS/proxy state, and database connectivity before escalating. Never use `docker compose down -v` on a deployment database.

## Backup and restore requirements

Backup tooling and the isolated restore procedure are documented in [the backup/restore operator guide](backup/README.md). The reusable scripts stream a custom-format PostgreSQL dump into `age`, publish only after successful dump/encryption/upload/checksum validation, and retain seven daily plus four weekly encrypted artifacts on the configured SSH destination. The restore command requires a separately created empty `_restore` or `_drill` database and never drops or cleans a database.

The systemd daily timer is a template and remains inactive in this repository. Production activation still requires the owner's RPO/RTO, an independently controlled off-server destination, verified SSH/age key custody, monitoring delivery for backup failure/staleness, and a production-like restore rehearsal. Keep encryption keys outside the VPS and backups. Determine whether and how R2 media needs independent backup; R2 alone is not a backup plan. A local restore does not prove production retention, schedule execution, alert delivery, or RPO/RTO.

## First deployment checklist

- Confirm the client VPS, DNS names, deployment operator, OS/architecture, capacity, firewall and supported Docker Compose versions.
- Generate unique production DB and application keys; place them in an approved secret store/private deployment file with restrictive permissions.
- Provision the Cloudflare Origin CA certificate or another valid origin certificate for all three names. Install it at the private paths configured in Compose.
- Set exact storefront/admin/API origins and trusted Cloudflare proxy ranges; set Cloudflare Full (strict), WAF controls and VPS ingress filtering.
- Build and identify immutable app image tags from the reviewed `main` revision; confirm rollback images are available.
- Take and verify an encrypted database backup before any first production migration; run migrations once and inspect output.
- Start API and frontends, check health/readiness and origin routing, verify host-only Secure admin cookies and CORS behavior, and confirm database is not externally reachable.
- Complete provider-specific Bachs and SendByte sandbox/account checks before enabling live credentials or real transactions.
- Configure monitoring, log retention/redaction, uptime checks, disk alerts, payment reconciliation and SendByte outbox schedules.
- Complete and record database restore and operational recovery drills, then obtain deployment/operations acceptance. These remain deployment acceptance requirements.

## Local runtime test-data discipline

Use only the local stack's disposable named volume and generated placeholder secrets. Do not connect to a client database, use real provider credentials, create payment sessions, or treat the temporary certificate and `.invalid` names as production TLS evidence. To fully reset local test data only, explicitly inspect the active Compose project and then remove its named volume; never use a volume-removal command against a production project.
