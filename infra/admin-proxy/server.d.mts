import type { Server } from "node:http";

export function createAdminProxy(options?: {
  signingKey?: Buffer;
  adminOrigin?: URL;
  browserOrigin?: URL;
  caddyPeer?: string | null;
}): Server;

export function canonicalAddress(address: string): string | null;
