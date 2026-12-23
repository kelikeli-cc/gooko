// Shared pairing link builder, LAN interface filter, and local-bootstrap credential helpers.
import { execFileSync } from "node:child_process";
import { timingSafeEqual } from "node:crypto";
import { rmSync } from "node:fs";
import { type NetworkInterfaceInfo, networkInterfaces } from "node:os";
import { join } from "node:path";
import { writeFileAtomic } from "./atomic-write.ts";

/** Virtual / tunnel / peer-to-peer macOS interfaces and Linux container bridges, which bloat pairing links and QR codes. */
const EXCLUDED_NIC = /^(bridge|utun|awdl|llw|vmenet|anpi|docker|podman|br-|veth|virbr|cni|flannel|lxcbr)/;

/**
 * 100.64.0.0/10 (shared address space), the range a mesh VPN commonly gives each of its devices. On macOS such an address
 * sits on a `utun` interface, next to the tunnels that are left out: it is the one a paired device reaches from
 * outside the home network, so it is kept.
 */
export function isMeshVpnAddress(address: string): boolean {
  const octets = address.split(".");
  if (octets.length !== 4 || !octets.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255)) return false;
  const second = Number(octets[1]);
  return Number(octets[0]) === 100 && second >= 64 && second <= 127;
}

export interface PairingPayload {
  readonly v: 1;
  readonly urls: readonly string[];
  readonly fp: string;
  readonly code: string;
}

/** Validates and normalizes a remote server address to `wss://host[:port]` (no path, query, hash, or credentials). */
export function normalizeServerUrl(value: string): string | undefined {
  try {
    const url = new URL(value.trim());
    if (url.protocol !== "wss:" || !url.hostname) return undefined;
    if (url.username || url.password) return undefined;
    if ((url.pathname !== "" && url.pathname !== "/") || url.search || url.hash) return undefined;
    return url.origin;
  } catch {
    return undefined;
  }
}

/** Strips IPv4-mapped IPv6 prefix (`::ffff:1.2.3.4` -> `1.2.3.4`) and zone ids. */
export function normalizeIp(address: string | undefined): string | undefined {
  if (!address) return undefined;
  const trimmed = address.trim().split("%")[0] ?? "";
  if (!trimmed) return undefined;
  return trimmed.startsWith("::ffff:") ? trimmed.slice("::ffff:".length) : trimmed;
}

/** True for IPv4/IPv6 loopback socket addresses (including IPv4-mapped IPv6). */
export function isLoopback(address: string | undefined): boolean {
  return address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1";
}

/**
 * True when a direct socket connection originates from this host itself: loopback OR one of this host's own
 * network interface addresses (e.g. local desktop app connecting via a LAN or mesh VPN address). A tunnel that ends on the
 * host (a VPN server, a reverse proxy, a relay client) gives a remote device the same address, so this alone never
 * makes a connection local: `isLocalConnection` also asks for the local secret. Never use it for `pair_local`
 * authentication either: `checkLocalPair` keeps the stricter `isLoopback` check.
 */
export function isLocalClientAddress(address: string | undefined, interfaces: NodeJS.Dict<NetworkInterfaceInfo[]> = networkInterfaces()): boolean {
  if (isLoopback(address)) return true;
  const normalized = normalizeIp(address);
  if (!normalized) return false;
  for (const list of Object.values(interfaces)) {
    for (const nic of list ?? []) {
      if (normalizeIp(nic.address) === normalized) return true;
    }
  }
  return false;
}

/** Constant-time match with the current run's 0600 secret, which only a process on the host, as its account, can read. */
function holdsLocalSecret(secret: string | undefined, expected: string | undefined): boolean {
  if (!expected || !secret) return false;
  const a = Buffer.from(secret, "utf8");
  const b = Buffer.from(expected, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Constant-time check for `pair_local`: must arrive over loopback and match the current run's 0600 secret. */
export function checkLocalPair(address: string | undefined, secret: string, expected: string | undefined): boolean {
  return isLoopback(address) && holdsLocalSecret(secret, expected);
}

/**
 * Whether a connection is the host's own app (`ClientContext.isLocal`): its socket comes from the host and its
 * `hello` carries the local secret. The address alone would also name a phone or a laptop that reaches the host
 * through a tunnel ending there. The desktop app always sends the field, empty when it holds no credential.
 */
export function isLocalConnection(
  address: string | undefined,
  secret: string | undefined,
  expected: string | undefined,
  interfaces?: NodeJS.Dict<NetworkInterfaceInfo[]>,
): boolean {
  return isLocalClientAddress(address, interfaces) && secret !== undefined && holdsLocalSecret(secret, expected);
}

/**
 * Collects the host's non-internal IPv4 addresses a device can reach it at: the LAN ones first (excluding
 * virtual/tunnel interfaces and link-local), then its mesh VPN addresses, whatever interface they are on.
 */
export function collectHostLanAddresses(interfaces: NodeJS.Dict<NetworkInterfaceInfo[]> = networkInterfaces()): string[] {
  const lan = new Set<string>();
  const mesh = new Set<string>();
  for (const [name, list] of Object.entries(interfaces)) {
    for (const nic of list ?? []) {
      if (nic.family !== "IPv4" || nic.internal || nic.address.startsWith("169.254.")) continue;
      if (isMeshVpnAddress(nic.address)) mesh.add(nic.address);
      else if (!EXCLUDED_NIC.test(name)) lan.add(nic.address);
    }
  }
  return [...lan, ...mesh];
}

/** A listen address that only this host can reach: 127.0.0.0/8, ::1 or `localhost`. */
export function isLoopbackBind(address: string): boolean {
  const host = address
    .trim()
    .replace(/^\[(.*)\]$/, "$1")
    .toLowerCase();
  return host === "localhost" || host === "::1" || /^127(?:\.\d{1,3}){3}$/.test(normalizeIp(host) ?? "");
}

/** A listen address that takes every interface (`0.0.0.0`, `::`; empty is what Node does with no host). */
export const isAnyBind = (address: string) => ["", "0.0.0.0", "::", "[::]"].includes(address.trim());

/**
 * The addresses of `collectHostLanAddresses` a device can reach the server at when it listens on `bind`: all of them
 * on every interface, none on loopback, and the one address when it is bound to just that.
 */
export function reachableLanAddresses(bind: string, interfaces: NodeJS.Dict<NetworkInterfaceInfo[]> = networkInterfaces()): string[] {
  const all = collectHostLanAddresses(interfaces);
  if (isAnyBind(bind)) return all;
  return all.filter((ip) => ip === normalizeIp(bind));
}

/**
 * The addresses of `reachableLanAddresses` as `wss://` URLs, plus the host's `.local` name (which resolves to whichever
 * interface the device shares, so only while the server listens on all of them).
 */
export function collectLanUrls(
  port: number,
  interfaces: NodeJS.Dict<NetworkInterfaceInfo[]> = networkInterfaces(),
  localHostName: string | undefined = macLocalHostName(),
  bind = "0.0.0.0",
): string[] {
  const urls = new Set<string>(reachableLanAddresses(bind, interfaces).map((ip) => `wss://${ip}:${port}`));
  const named = localNameUrl(port, bind, localHostName);
  if (named) urls.add(named);
  return [...urls];
}

/** The server at the host's `.local` name; undefined without one, or while it does not listen on every interface. */
export function localNameUrl(port: number, bind: string, localHostName: string | undefined = macLocalHostName()): string | undefined {
  return isAnyBind(bind) && localHostName?.trim() ? `wss://${localHostName.trim().toLowerCase()}.local:${port}` : undefined;
}

/**
 * Full ordered, deduplicated list of server URLs for a pairing link: the LAN and mesh VPN addresses the server listens
 * on (`bind`), then settings.publicUrls and GOOKO_PUBLIC_URLS (a tunnel or proxy can end on this host's loopback).
 */
export function pairingUrls(
  port: number,
  publicUrls: readonly string[] = [],
  env: NodeJS.ProcessEnv = process.env,
  interfaces?: NodeJS.Dict<NetworkInterfaceInfo[]>,
  localHostName?: string,
  bind = "0.0.0.0",
): string[] {
  const urls = new Set<string>(isLoopbackBind(bind) ? [] : collectLanUrls(port, interfaces, localHostName, bind));
  const extra = [...publicUrls, ...(env.GOOKO_PUBLIC_URLS ?? "").split(",")];
  for (const raw of extra) {
    const normalized = normalizeServerUrl(raw);
    if (normalized) urls.add(normalized);
  }
  return [...urls];
}

export function buildPairingLink(payload: PairingPayload): string {
  return `gooko://pair#${Buffer.from(JSON.stringify(payload)).toString("base64url")}`;
}

/** Atomically writes `~/.gooko/server/local.json` with strict 0600 permissions so an existing file cannot keep lax mode. */
export function writeLocalCredential(serverDir: string, data: { port: number; fp: string; secret: string }): string {
  const target = join(serverDir, "local.json");
  writeFileAtomic(target, `${JSON.stringify({ v: 1, ...data }, null, 2)}\n`, 0o600);
  return target;
}

export function removeLocalCredential(serverDir: string): void {
  rmSync(join(serverDir, "local.json"), { force: true });
}

let cachedLocalHostName: string | null | undefined;

function macLocalHostName(): string | undefined {
  if (cachedLocalHostName !== undefined) return cachedLocalHostName ?? undefined;
  try {
    cachedLocalHostName = execFileSync("scutil", ["--get", "LocalHostName"], { encoding: "utf8", timeout: 2000 }).trim() || null;
  } catch {
    cachedLocalHostName = null;
  }
  return cachedLocalHostName ?? undefined;
}
