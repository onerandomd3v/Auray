# COD-386 SendByte webhook verification receiver

This is a temporary, loopback-only receiver for validating SendByte endpoint setup. It verifies the SDK signature and timestamp, returns normalized metadata with `processed: false`, and does not write to orders, the email outbox, or any database.

## Get a temporary HTTPS URL

Install `cloudflared` using Cloudflare's official Windows download, then start a temporary Cloudflare Quick Tunnel to the loopback port. Keep the tunnel terminal open. In PowerShell:

```powershell
cloudflared tunnel --url http://127.0.0.1:4179
```

Cloudflare prints a temporary `https://<random-name>.trycloudflare.com` URL. Enter that URL with `/webhooks/sendbyte` appended in SendByte's Add endpoint form. For example, if Cloudflare prints `https://example.trycloudflare.com`, enter `https://example.trycloudflare.com/webhooks/sendbyte`. The hostname changes whenever a new Quick Tunnel starts. Do not use a production hostname or leave the tunnel running after verification. Cloudflare documents that anyone with this temporary URL can reach the local service, so keep the receiver bound to loopback, preserve signature verification, and stop the tunnel after the test.

Add the endpoint, then copy its generated signing secret. Do not paste the secret into chat, a command, or shell history. In a separate PowerShell terminal, securely save it using the masked prompt:

```powershell
& .\apps\api\scripts\set-sendbyte-webhook-secret.ps1
```

The script confirms the target `.env.local` is Git-ignored, prompts without echoing the value, updates only `SENDBYTE_WEBHOOK_SECRET`, and never prints the secret. It preserves other existing entries. Do not commit the file.

## Start the receiver

From the repository root, start the receiver in another PowerShell terminal:

```powershell
pnpm --filter @auray/api sendbyte:webhook:listen
```

It reads `apps/api/.env.local` and listens only on `127.0.0.1:4179`. Override the local port with `SENDBYTE_WEBHOOK_PORT` if needed; if you change it, restart the tunnel with the same port.

The receiver accepts only `POST /webhooks/sendbyte`, requires a `sendbyte-signature` that passes the SDK's default 300-second freshness check, requires `webhook-id`, caps request bodies at 1 MiB, and rejects non-identity content encodings. It logs neither request headers nor bodies. A `200` response reports `processed: false`; it is an acknowledgment for signature/normalization verification only and must not be interpreted as an email status update.

Stop the tunnel with Ctrl+C, then stop the receiver with Ctrl+C. Authenticated webhook delivery is verified only after a real SendByte test event reaches this receiver and returns HTTP 200. The deterministic tests use a local test secret and are not provider-delivery evidence.
