import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { fieldsOf } from "../src/gooko/answers.ts";
import { devicesSnapshot, memberAnswers } from "../src/members.ts";
import { Store } from "../src/store.ts";
import { scratch } from "./helpers.ts";

const invite = (userId: string) => ({ link: `gooko://pair#${userId}`, code: "X", shortCode: "00000000", urls: [], fingerprint: "fp", expiresAt: 0 });

test("a new server has one owner, with a random id like everyone", () => {
  const path = join(scratch("accounts-"), "app.sqlite");
  const store = new Store(path);
  const [owner, ...others] = store.accounts.listUsers();
  assert.equal(others.length, 0);
  assert.equal(owner?.role, "owner");
  assert.match(owner?.id ?? "", /^u[0-9a-f]{8}$/);
  assert.equal(store.accounts.owner().id, owner?.id);
  // A second start makes no second owner.
  store.close();
  assert.equal(new Store(path).accounts.listUsers().length, 1);
});

test("an invite pairs a device of that member, who becomes active", () => {
  const store = new Store(join(scratch("accounts-"), "app.sqlite"));
  const member = store.accounts.createMember("  Bob  ");
  assert.equal(member.name, "Bob");
  assert.equal(member.status, "invited");
  const code = store.createPairingCode(member.id, 60_000);
  const paired = store.redeemPairingCode(code, "iPhone");
  assert.ok(paired.ok);
  assert.equal(paired.device.userId, member.id);
  assert.equal(store.accounts.user(member.id)?.status, "active");
  assert.equal(store.deviceByToken(paired.token)?.userId, member.id);
  // The owner's own pairing is unchanged.
  const own = store.redeemPairingCode(store.createPairingCode(store.accounts.owner().id), "Mac");
  assert.ok(own.ok);
  assert.equal(own.device.userId, store.accounts.owner().id);
  assert.equal(store.registerDevice("this Mac").device.userId, store.accounts.owner().id);
});

test("disabling a member stops all their devices and unused codes; enabling lets them back", () => {
  const store = new Store(join(scratch("accounts-"), "app.sqlite"));
  const member = store.accounts.createMember("Bob");
  const pending = store.createPairingCode(member.id, 60_000);
  const paired = store.redeemPairingCode(store.createPairingCode(member.id, 60_000), "iPhone");
  assert.ok(paired.ok);
  store.accounts.setUserStatus(member.id, "disabled");
  assert.equal(store.deviceByToken(paired.token), undefined);
  assert.equal(store.isDeviceActive(paired.device.id), false);
  assert.deepEqual(store.revokedAmong([paired.device.id]), [paired.device.id]);
  assert.deepEqual(store.redeemPairingCode(pending, "iPad"), { ok: false, reason: "used" });
  assert.throws(() => store.createPairingCode(member.id, 60_000));
  store.accounts.setUserStatus(member.id, "active");
  assert.equal(store.accounts.user(member.id)?.status, "active");
  assert.equal(store.deviceByToken(paired.token)?.id, paired.device.id);
  // The owner is never disabled.
  const ownerId = store.accounts.owner().id;
  assert.equal(store.accounts.setUserStatus(ownerId, "disabled"), undefined);
  assert.equal(store.accounts.user(ownerId)?.status, "active");
});

test("members: inviting one, and disabling one drops their sockets; never the owner", () => {
  const store = new Store(join(scratch("accounts-"), "app.sqlite"));
  const dropped: string[] = [];
  const people = memberAnswers(store, invite, (id) => dropped.push(id));
  const created = people["members.create"](fieldsOf({ name: "Bob" }));
  const member = created.members.find((m) => m.role === "member");
  assert.ok(member);
  assert.equal(created.invite.link, `gooko://pair#${member.id}`);
  assert.equal(member.status, "invited");
  people["members.setEnabled"](fieldsOf({ id: member.id, enabled: false }));
  assert.deepEqual(dropped, [member.id]);
  assert.throws(() => people["members.setEnabled"](fieldsOf({ id: store.accounts.owner().id, enabled: false })));
  assert.throws(() => people["members.setEnabled"](fieldsOf({ id: member.id })));
  assert.throws(() => people["members.invite"](fieldsOf({ id: "nobody" })));
});

test("an offline device keeps how it last connected", () => {
  const path = join(scratch("accounts-"), "app.sqlite");
  const store = new Store(path);
  const phone = store.registerDevice("iPhone").device;
  const mini = store.registerDevice("Mac mini").device;
  const never = store.registerDevice("New").device;
  store.accounts.noteConnection(phone.id, "ios", false);
  store.accounts.noteConnection(mini.id, "macos", true);
  const online = [{ deviceId: mini.id, deviceName: "Mac mini", isLocal: false, platform: "macos" as const, connectedAt: 0, lastActiveAt: 0 }];
  const byId = new Map(devicesSnapshot(store, online).map((d) => [d.id, d]));
  assert.deepEqual([byId.get(phone.id)?.online, byId.get(phone.id)?.platform, byId.get(phone.id)?.isLocal], [false, "ios", false]);
  // Online, the live connection wins.
  assert.deepEqual([byId.get(mini.id)?.online, byId.get(mini.id)?.isLocal], [true, false]);
  assert.equal(byId.get(never.id)?.platform, undefined);
  assert.equal("lastPlatform" in (byId.get(phone.id) ?? {}), false);
  // Its connection ends: it was active until then.
  store.accounts.markSeen(phone.id, 1234);
  assert.equal(store.listDevices().find((d) => d.id === phone.id)?.lastSeenAt, 1234);
});
