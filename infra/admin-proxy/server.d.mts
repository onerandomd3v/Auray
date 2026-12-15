import type { Server } from "node:http";

export const ADMIN_UPSTREAM_TIMEOUT_MS: 35_000;

export function createAdminProxy(options?: {
  signingKey?: Buffer;
  adminOrigin?: URL;
  browserOrigin?: URL;
  caddyPeer?: string | null;
}): Server;

export function canonicalAddress(address: string): string | null;
