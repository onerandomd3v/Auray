import assert from "node:assert/strict";

let input = "";
for await (const chunk of process.stdin) input += chunk;
const compose = JSON.parse(input);
const services = compose.services;
const networks = compose.networks;

function networkKey(service, suffix) {
  return Object.keys(service.networks ?? {}).find((name) => name.endsWith(suffix));
}

const proxy = networkKey(services.admin, "proxy");
const ingress = networkKey(services["admin-proxy"], "admin-ingress");
const origin = networkKey(services["admin-proxy"], "admin-origin");
const frontend = networkKey(services.admin, "frontend");
assert.equal(proxy, undefined, "admin must not attach to general public proxy network");
assert.ok(ingress, "signer must join dedicated admin ingress");
assert.ok(origin, "signer must join dedicated admin origin");
assert.ok(frontend, "admin must retain private API network access");
assert.ok(networkKey(services.caddy, "proxy"), "Caddy retains public ingress network");
assert.ok(networkKey(services.caddy, "admin-ingress"), "Caddy reaches signer through dedicated ingress");
assert.equal(networkKey(services.caddy, "admin-origin"), undefined, "Caddy cannot bypass signer to reach admin origin");
assert.ok(networkKey(services.admin, "admin-origin"), "admin origin is reachable by admin app");
assert.equal(networkKey(services["admin-proxy"], "proxy"), undefined, "signer is not exposed to general proxy peers");

const ingressNetwork = networks[ingress];
assert.equal(ingressNetwork.internal, true, "admin ingress must be internal");
assert.equal(networks[origin].internal, true, "admin origin must be internal");
const caddyAddress = services.caddy.networks[ingress].ipv4_address;
assert.ok(caddyAddress, "Caddy needs its fixed signer peer address");
assert.equal(services["admin-proxy"].environment.ADMIN_PROXY_TRUSTED_CADDY_PEER, caddyAddress);
assert.equal(services["admin-proxy"].environment.ADMIN_PUBLIC_ORIGIN, services.admin.environment.ADMIN_PUBLIC_ORIGIN);

process.stdout.write("Verified isolated admin ingress, fixed Caddy peer and private origin networks.\n");
