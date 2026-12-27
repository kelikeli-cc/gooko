// The owner's `members.*` requests: the people on this server, inviting one with a pairing link of their own, renaming,
// disabling and enabling (docs/multi-user.md §4.1). Only the owner may make them; nobody can read a member's content here.
import { clientError, invalidParams } from "./client-errors.ts";
import type { Fields } from "./gooko/answers.ts";
import { buildPairingLink } from "./pairing.ts";
import type { OnlineDeviceInfo, RequestMethod } from "./protocol.ts";
import type { RpcResult } from "./shared/rpc-contracts.ts";
import type { DeviceInfo, MemberInfo, PairingInvite } from "./shared/rpc-results.ts";
import type { Store } from "./store.ts";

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

type MemberMethod = Extract<RequestMethod, `members.${string}`>;

/**
 * What the owner does with the people of this Gooko. `invite` makes a pairing link for one; `disconnect` drops the live
 * sockets of one who was just disabled.
 */
export function memberAnswers(
  store: Store,
  invite: (userId: string) => PairingInvite,
  disconnect: (userId: string) => void,
): { readonly [M in MemberMethod]: (fields: Fields<M>) => RpcResult<M> } {
  const known = (id: string) => {
    const user = store.accounts.user(id);
    if (!user) throw clientError("Member not found", "找不到这个成员", "not_found");
    return user;
  };
  return {
    "members.list": () => ({ members: listMembers(store) }),
    "members.create": ({ str }) => {
      const user = store.accounts.createMember(str("name") ?? "");
      return { members: listMembers(store), invite: invite(user.id) };
    },
    "members.invite": ({ need }) => ({ members: listMembers(store), invite: invite(known(need("id")).id) }),
    "members.rename": ({ need, str }) => {
      store.accounts.renameUser(known(need("id")).id, str("name") ?? "");
      return { members: listMembers(store) };
    },
    "members.setEnabled": ({ need, bool }) => {
      const { id, role } = known(need("id"));
      const enabled = bool("enabled");
      if (enabled === undefined) throw invalidParams("enabled is required");
      if (role === "owner") throw clientError("The admin can’t be disabled", "管理员不能停用");
      store.accounts.setUserStatus(id, enabled ? "active" : "disabled");
      if (!enabled) disconnect(id);
      return { members: listMembers(store) };
    },
  };
}

/** Devices that still work, with whether each is online now (Settings › Computer & devices; the server keeps each person's own). */
export function devicesSnapshot(store: Store, online: readonly OnlineDeviceInfo[]): DeviceInfo[] {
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
