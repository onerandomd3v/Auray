import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const rendered = JSON.parse(await readFile(process.argv[2], "utf8"));
const routes = rendered.apps?.http?.servers;
assert.ok(routes, "rendered Caddy config contains HTTP servers");
const serialized = JSON.stringify(routes);
assert.match(serialized, /admin\.example\.invalid/, "admin host is configured");
assert.match(serialized, /admin-proxy:3002/, "admin host forwards to signer");
assert.match(serialized, /X-Auray-Client-Address/, "Caddy overwrites the trusted address header");
assert.doesNotMatch(serialized, /admin:3001/, "Caddy has no direct admin upstream bypass");

process.stdout.write("Verified rendered admin route targets the signer only.\n");
