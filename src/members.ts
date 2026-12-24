// The owner's `members` request: the people on this server, inviting one with a pairing link of their own, renaming,
// disabling and enabling (docs/multi-user.md §4.1). Only the owner may call it; nobody can read a member's content here.
import { clientError } from "./client-errors.ts";
import { buildPairingLink } from "./pairing.ts";
import type { OnlineDeviceInfo, UserRole } from "./protocol.ts";
import type { Store } from "./store.ts";

export interface MemberInfo {
  readonly id: string;
  readonly name: string;
  readonly role: UserRole;
  readonly status: "invited" | "active" | "disabled";
  readonly createdAt: number;
  /** Devices that still work. */
  readonly devices: number;
  readonly lastSeenAt: number | null;
}

export interface PairingInvite {
  readonly link: string;
  readonly code: string;
  /** 6 digits to type instead of the link (src/pairing-code.ts). */
  readonly shortCode: string;
  readonly urls: readonly string[];
  readonly fingerprint: string;
  readonly expiresAt: number;
}

const INVITE_TTL_MS = 10 * 60_000;

/** A one-time pairing for a device of `userId`, at the server of `urls`. */
export function createInvite(store: Store, userId: string, urls: readonly string[], fingerprint: string): PairingInvite {
  const { code, shortCode } = store.accounts.createInvite(userId, INVITE_TTL_MS);
  return { link: buildPairingLink({ v: 1, urls, fp: fingerprint, code }), code, shortCode, urls, fingerprint, expiresAt: Date.now() + INVITE_TTL_MS };
}

export function listMembers(store: Store): MemberInfo[] {
  const devices = store.listDevices().filter((d) => !d.revokedAt);
  return store.accounts.listUsers().map((user) => {
    const own = devices.filter((d) => d.userId === user.id);
    const seen = own.map((d) => d.lastSeenAt ?? 0).filter(Boolean);
    return {
      id: user.id,
      name: user.name,
      role: user.role,
      status: user.status,
      createdAt: user.createdAt,
      devices: user.status === "disabled" ? 0 : own.length,
      lastSeenAt: seen.length > 0 ? Math.max(...seen) : null,
    };
  });
}

/**
 * Runs one `members` operation for the owner. `invite` makes a pairing link for that person; `disconnect` drops the
 * live sockets of a person who was just disabled.
 */
export function handleMembers(
  store: Store,
  role: UserRole,
  params: Readonly<Record<string, unknown>>,
  invite: (userId: string) => PairingInvite,
  disconnect: (userId: string) => void,
): { members: MemberInfo[]; invite?: PairingInvite } {
  if (role !== "owner") throw clientError("Only the admin can manage members", "只有管理员可以管理成员");
  const op = typeof params.op === "string" ? params.op : "list";
  const id = typeof params.id === "string" ? params.id : "";
  const name = typeof params.name === "string" ? params.name : "";
  const known = () => {
    const user = store.accounts.user(id);
    if (!user) throw clientError("Member not found", "找不到这个成员");
    return user;
  };
  switch (op) {
    case "list":
      return { members: listMembers(store) };
    case "create": {
      const user = store.accounts.createMember(name);
      return { members: listMembers(store), invite: invite(user.id) };
    }
    case "invite":
      return { members: listMembers(store), invite: invite(known().id) };
    case "rename":
      known();
      store.accounts.renameUser(id, name);
      return { members: listMembers(store) };
    case "disable":
    case "enable": {
      if (known().role === "owner") throw clientError("The admin can’t be disabled", "管理员不能停用");
      store.accounts.setUserStatus(id, op === "disable" ? "disabled" : "active");
      if (op === "disable") disconnect(id);
      return { members: listMembers(store) };
    }
    default:
      throw new Error(`unknown members op: ${op}`);
  }
}

/** Devices that still work, with whether each is online now (Settings › Computer & devices; the server keeps each person's own). */
export function devicesSnapshot(store: Store, online: readonly OnlineDeviceInfo[]) {
  const onlineById = new Map(online.map((d) => [d.deviceId, d]));
  return store
    .listDevices()
    .filter((d) => !d.revokedAt)
    .map(({ lastPlatform, lastLocal, ...d }) => {
      const live = onlineById.get(d.id);
      // Away, a device shows how it last connected (an iPhone stays a phone).
      const isLocal = live ? live.isLocal : (lastLocal ?? undefined);
      const platform = live ? live.platform : (lastPlatform ?? undefined);
      return { ...d, online: Boolean(live), ...(isLocal !== undefined ? { isLocal } : {}), ...(platform ? { platform } : {}) };
    });
}
