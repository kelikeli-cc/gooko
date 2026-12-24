// The computers a person's agents may work on besides the one Gooko runs on. Their own come to the server through their
// Gooko app (link.ts); others, such as a server without the app, the server signs in to with SSH, as its own account:
// those are the owner's. The work itself, commands and files, is pi-env's: a small daemon on that computer, started when it
// is needed. A call names its machine, and one that cannot be reached fails: nothing meant for it ever runs elsewhere.
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { Connection, RemoteExecutionEnv, RemoteInfo, SshConnectOptions } from "@earendil-works/pi-env";
import type { WebSocket } from "ws";
import { clientError } from "../client-errors.ts";
import type { GookoHome } from "../home.ts";
import { personDir } from "../people.ts";
import type { MachineCheck, MachineInfo } from "../protocol.ts";
import { loadPersonSettings, savePersonSettings } from "../settings.ts";
import type { Store } from "../store.ts";
import { MachineLink } from "./link.ts";
import { type SavedMachines, type SshMachine, sshAddress } from "./saved.ts";

/** Read when a machine is first used: most servers never need it. */
const piEnv = () => import("@earendil-works/pi-env");

const IDLE_MS = 10 * 60_000;
const NAME_CHARS = 60;

/** A machine at work: its files and commands, and what it said of itself. */
export interface Machine {
  readonly name: string;
  readonly env: RemoteExecutionEnv;
  readonly home: string;
  readonly platform: string;
}

interface Opened {
  readonly connection: Connection;
  uses: number;
  idle?: NodeJS.Timeout;
}

export interface MachinesOptions {
  readonly home: GookoHome;
  readonly store: Pick<Store, "listDevices" | "isDeviceActive" | "accounts" | "listConversations">;
  /** Starts a conversation's agent again, after its turn: it has the tools it started with. */
  readonly recycle: (conversationId: string) => Promise<unknown>;
}

export class Machines {
  readonly #options: MachinesOptions;
  /** By device id. */
  readonly #links = new Map<string, MachineLink>();
  /** By machine id. */
  readonly #opened = new Map<string, Opened>();
  /** What `checkSsh` showed: only a key its person has seen is trusted. */
  readonly #shownKeys = new Map<string, { readonly lines: string[]; readonly fingerprints: readonly string[] }>();

  constructor(options: MachinesOptions) {
    this.#options = options;
  }

  list(userId: string): MachineInfo[] {
    const { devices, ssh } = this.#saved(userId);
    const own = this.#options.store
      .listDevices(userId)
      .filter(({ id, revokedAt }) => !revokedAt && devices.includes(id))
      .map(({ id, name }): MachineInfo => ({ id, name, kind: "app", online: this.#links.get(id)?.open === true }));
    const reached = this.#isOwner(userId) ? ssh.map(({ id, name, address }): MachineInfo => ({ id, name, kind: "ssh", address })) : [];
    // An agent asks for a machine by its name: two that share one are told apart.
    const taken = new Set<string>();
    return [...own, ...reached].map((machine) => {
      let name = machine.name;
      for (let n = 2; taken.has(sameName(name)); n++) name = `${machine.name} (${n})`;
      taken.add(sameName(name));
      return { ...machine, name };
    });
  }

  /** The app of `deviceId` lets its person's agents in, over `socket`. */
  attach(socket: WebSocket, device: { readonly id: string; readonly userId: string }): void {
    this.#links.get(device.id)?.close(4409, "replaced");
    const link = new MachineLink(socket);
    this.#links.set(device.id, link);
    socket.on("close", () => {
      if (this.#links.get(device.id) !== link) return;
      this.#links.delete(device.id);
      this.#close(device.id);
    });
    this.#keepDevice(device, true);
  }

  /** The app of `deviceId` no longer does. */
  detach(device: { readonly id: string; readonly userId: string }): void {
    this.#links.get(device.id)?.close(1000, "turned off");
    this.#keepDevice(device, false);
  }

  /** Its agents ask for a device by its name. */
  renamed({ id, userId }: { readonly id: string; readonly userId: string }): void {
    if (this.#saved(userId).devices.includes(id)) this.#changed(userId);
  }

  /** Drops the connections of devices that no longer count (revoked, or their person disabled). */
  dropInactive(): void {
    for (const [id, link] of this.#links) if (!this.#options.store.isDeviceActive(id)) link.close(4403, "device revoked");
  }

  /** Runs `work` on the person's machine called `name`; when it cannot, says why in words for the agent that asked. */
  async use<T>(userId: string, name: string, work: (machine: Machine) => Promise<T>): Promise<T> {
    this.dropInactive();
    const machines = this.list(userId);
    const machine = machines.find((one) => sameName(one.name) === sameName(name));
    if (!machine) throw new Error(`No machine is called "${name}". Your person's machines: ${machines.map((one) => one.name).join(", ") || "none"}.`);
    if (machine.kind === "app" && !machine.online)
      throw new Error(
        `${machine.name} is offline: it has to be awake with the Gooko app open. Nothing was done, there or anywhere else. Tell your person, and do not do it on another machine instead.`,
      );
    const opened = this.#opened.get(machine.id) ?? (await this.#open(userId, machine));
    clearTimeout(opened.idle);
    opened.uses += 1;
    try {
      const { RemoteExecutionEnv, nodePlatform } = await piEnv();
      const info: RemoteInfo = await opened.connection.info().catch((error: Error) => {
        // pi-env's own words say to remove the key: an agent could take them up on it.
        const why = error.message.startsWith("The host key of")
          ? "it does not show an SSH key your person has trusted. Only they can say that it is right, with Check in Settings → Computer & devices"
          : error.message;
        throw new Error(`${machine.name} could not be reached: ${why}. Nothing was done, there or anywhere else.`);
      });
      const env = new RemoteExecutionEnv({ connection: opened.connection, id: `machine:${machine.id}`, cwd: info.home });
      return await work({ name: machine.name, env, home: info.home, platform: nodePlatform(info).platform });
    } finally {
      opened.uses -= 1;
      if (opened.uses === 0) opened.idle = setTimeout(() => this.#close(machine.id, opened), IDLE_MS).unref();
    }
  }

  /** Adds a machine reached with SSH; whether it can be is `checkSsh`'s to say. */
  addSsh(userId: string, input: { readonly name: string; readonly address: string }): string {
    const address = input.address.trim();
    if (!sshAddress(address))
      throw clientError("Enter a host, user@host or a name from the SSH configuration", "请输入服务器地址、user@host，或 SSH 配置里的名字");
    const name = (input.name.trim() || address).replace(/\s+/g, " ").slice(0, NAME_CHARS);
    if (this.list(userId).some((one) => sameName(one.name) === sameName(name)))
      throw clientError(`There is already a computer called ${name}`, `已经有一台叫「${name}」的电脑`);
    const machine: SshMachine = { id: randomUUID(), name, address };
    this.#save(userId, { ssh: [...this.#saved(userId).ssh, machine] });
    return machine.id;
  }

  async removeSsh(userId: string, id: string): Promise<void> {
    const machine = this.#ssh(userId, id);
    this.#close(id);
    this.#shownKeys.delete(id);
    this.#save(userId, { ssh: this.#saved(userId).ssh.filter((one) => one.id !== id) });
    await (await piEnv()).forgetHostKey(this.#target(userId, machine));
  }

  async checkSsh(userId: string, id: string): Promise<MachineCheck> {
    const machine = this.#ssh(userId, id);
    const target = this.#target(userId, machine);
    const { detectPlatform, scanHostKey, HostKeyUnknownError, HostKeyChangedError } = await piEnv();
    try {
      await detectPlatform(target);
      const name = this.list(userId).find((one) => one.id === id)?.name ?? machine.name;
      return { status: "ok", platform: await this.use(userId, name, async ({ platform }) => platform) };
    } catch (error) {
      const changed = error instanceof HostKeyChangedError;
      if (!changed && !(error instanceof HostKeyUnknownError)) return { status: "failed", error: messageOf(error) };
      try {
        const { lines, fingerprints: found } = await scanHostKey(target);
        // As ssh-keygen says them, with the alias the key is kept under: "256 SHA256:… gooko-… (ED25519)".
        const fingerprints = found.map((one) => one.replace(/^\d+ (\S+) .*\((.+)\)$/, "$2 $1"));
        this.#shownKeys.set(id, { lines, fingerprints });
        return { status: changed ? "changed_key" : "unknown_key", fingerprints };
      } catch (scanning) {
        return { status: "failed", error: messageOf(scanning) };
      }
    }
  }

  /** Trusts the key `checkSsh` showed, in place of any other. */
  async trustSsh(userId: string, id: string, fingerprints: readonly string[]): Promise<void> {
    const target = this.#target(userId, this.#ssh(userId, id));
    const shown = this.#shownKeys.get(id);
    if (!shown || shown.fingerprints.join() !== fingerprints.join()) throw clientError("Check the connection again first", "请先重新检查连接");
    const { acceptHostKey, forgetHostKey } = await piEnv();
    await forgetHostKey(target);
    await acceptHostKey(target, shown.lines);
    this.#shownKeys.delete(id);
  }

  close(): void {
    for (const id of [...this.#opened.keys()]) this.#close(id);
  }

  async #open(userId: string, machine: MachineInfo): Promise<Opened> {
    const { Connection, sshConnection } = await piEnv();
    // Another call may have opened it meanwhile.
    const there = this.#opened.get(machine.id);
    if (there) return there;
    const connection =
      machine.kind === "app"
        ? new Connection({
            transport: async (token, events) => {
              const link = this.#links.get(machine.id);
              if (!link) throw new Error("it is offline");
              return link.serve(token, events);
            },
          })
        : sshConnection({ ...this.#target(userId, this.#ssh(userId, machine.id)), loginShell: true }).connection;
    const opened: Opened = { connection, uses: 0 };
    this.#opened.set(machine.id, opened);
    return opened;
  }

  #close(id: string, only?: Opened): void {
    const opened = this.#opened.get(id);
    if (!opened || (only && opened !== only)) return;
    clearTimeout(opened.idle);
    this.#opened.delete(id);
    void opened.connection.close();
  }

  #target(userId: string, { id, address }: SshMachine): SshConnectOptions {
    const place = sshAddress(address);
    if (!place) throw new Error(`not an SSH address: ${address}`);
    return { ...place, hostKeyAlias: `gooko-${id}`, knownHostsFile: join(personDir(this.#options.home, userId), "known_hosts") };
  }

  #ssh(userId: string, id: string): SshMachine {
    const machine = this.#isOwner(userId) ? this.#saved(userId).ssh.find((one) => one.id === id) : undefined;
    if (!machine) throw clientError("This computer is no longer there", "这台电脑已经不在了");
    return machine;
  }

  #isOwner(userId: string): boolean {
    return this.#options.store.accounts.user(userId)?.role === "owner";
  }

  #saved(userId: string): SavedMachines {
    return loadPersonSettings(this.#options.home, userId).machines;
  }

  #save(userId: string, patch: Partial<SavedMachines>): void {
    savePersonSettings(this.#options.home, userId, { machines: { ...this.#saved(userId), ...patch } });
    this.#changed(userId);
  }

  /** The machines of a person's agents are others now, or are named differently. A scheduled run has none. */
  #changed(userId: string): void {
    for (const row of this.#options.store.listConversations()) {
      if (row.userId === userId && row.kind !== "run") void this.#options.recycle(row.id).catch(() => undefined);
    }
  }

  #keepDevice({ id, userId }: { readonly id: string; readonly userId: string }, on: boolean): void {
    const { devices } = this.#saved(userId);
    if (devices.includes(id) === on) return;
    this.#save(userId, { devices: on ? [...devices, id] : devices.filter((one) => one !== id) });
  }
}

/** Names are compared as they are read: macOS writes "Alice’s Mac", a model or a person "alice's mac". */
const sameName = (name: string) => name.trim().toLowerCase().replaceAll("’", "'");
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
