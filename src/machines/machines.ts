// The computers a person's agents may work on besides the one Gooko runs on. Their own come to the server through their
// Gooko app (link.ts); others, such as a server without the app, the server signs in to with SSH, as its own account:
// those are the owner's. The work itself, commands and files, is pi-env's: a small daemon on that computer, started when it
// is needed. A call names its machine, and one that cannot be reached fails: nothing meant for it ever runs elsewhere.
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { Connection, RemoteExecutionEnv, SshConnectOptions } from "@earendil-works/pi-env";
import type { WebSocket } from "ws";
import { clientError } from "../client-errors.ts";
import type { GookoHome } from "../home.ts";
import { personDir } from "../people.ts";
import type { MachineCheck, MachineInfo } from "../protocol.ts";
import { loadPersonSettings, savePersonSettings } from "../settings.ts";
import type { Store } from "../store.ts";
import { MachineLink } from "./link.ts";
import { type SavedMachines, type SshMachine, sameName, sshAddress } from "./saved.ts";

/** Read when a machine is first used: most servers never need it. */
const piEnv = () => import("@earendil-works/pi-env");

const IDLE_MS = 10 * 60_000;
const NAME_CHARS = 60;

interface Opened {
  readonly connection: Promise<Connection>;
  uses: number;
  idle?: NodeJS.Timeout;
}

interface MachinesOptions {
  readonly home: GookoHome;
  readonly store: Pick<Store, "listDevices" | "accounts" | "listConversations">;
  /** Starts a conversation's agent again, after its turn: it has the tools it started with. */
  readonly recycle: (conversationId: string) => Promise<unknown>;
}

export class Machines {
  readonly #options: MachinesOptions;
  /** By device id. */
  readonly #links = new Map<string, MachineLink>();
  /** By machine id. */
  readonly #opened = new Map<string, Opened>();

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
    this.#links.get(device.id)?.close(4409, "it connected again");
    this.#close(device.id);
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

  /** A device was removed: its agents' other machines may go by other names now. */
  revoked({ id, userId }: { readonly id: string; readonly userId: string }): void {
    this.#links.get(id)?.close(4401, "it was removed");
    this.#close(id);
    this.#keepDevice({ id, userId }, false);
  }

  /**
   * Runs `work` with the files and commands of the person's machine `id`; when it cannot, says why in words for the agent
   * that asked. `name` is what the agent calls it: another machine may go by that name since it started.
   */
  async use<T>(userId: string, { id, name }: { readonly id: string; readonly name: string }, work: (env: RemoteExecutionEnv) => Promise<T>): Promise<T> {
    const machines = this.list(userId);
    const machine = machines.find((one) => one.id === id);
    if (!machine) throw new Error(`No machine is called "${name}". Your person's machines: ${machines.map((one) => one.name).join(", ") || "none"}.`);
    if (machine.kind === "app" && !machine.online)
      throw new Error(
        `${machine.name} is offline: it has to be awake with the Gooko app open. Nothing was done, there or anywhere else. Tell your person, and do not do it on another machine instead.`,
      );
    const { HostKeyUnknownError, HostKeyChangedError } = await piEnv();
    const { env, release } = await this.#hold(userId, machine).catch((error: Error) => {
      // pi-env's own words say to remove the key: an agent could take them up on it.
      const why =
        error instanceof HostKeyUnknownError || error instanceof HostKeyChangedError
          ? "it does not show an SSH key your person has trusted. Only they can say that it is right, with Test connection in Settings → Computer & devices"
          : error.message;
      throw new Error(`${machine.name} could not be reached: ${why}. Nothing was done, there or anywhere else.`);
    });
    try {
      return await work(env);
    } finally {
      release();
    }
  }

  /** Adds a machine reached with SSH; whether it can be is `checkSsh`'s to say. */
  addSsh(userId: string, input: { readonly name: string; readonly address: string }): string {
    const address = input.address.trim();
    if (!sshAddress(address))
      throw clientError("Enter a server address, user@host, or a name from the SSH configuration", "请输入服务器地址、user@host，或 SSH 配置里的名称");
    const name = (input.name.trim() || address).replace(/\s+/g, " ").slice(0, NAME_CHARS);
    if (this.list(userId).some((one) => sameName(one.name) === sameName(name)))
      throw clientError(
        `“${name}” is already the name of another computer or server. Choose a different one.`,
        `「${name}」已被另一台电脑或服务器使用，请换个名称`,
      );
    const machine: SshMachine = { id: randomUUID(), name, address };
    this.#save(userId, { ssh: [...this.#saved(userId).ssh, machine] });
    return machine.id;
  }

  async removeSsh(userId: string, id: string): Promise<void> {
    const machine = this.#ssh(userId, id);
    this.#close(id);
    this.#save(userId, { ssh: this.#saved(userId).ssh.filter((one) => one.id !== id) });
    await (await piEnv()).forgetHostKey(this.#target(userId, machine));
  }

  async checkSsh(userId: string, id: string): Promise<MachineCheck> {
    const target = this.#target(userId, this.#ssh(userId, id));
    const { connectSsh, HostKeyUnknownError, HostKeyChangedError } = await piEnv();
    try {
      // A connection of its own: one that is open may be dead, and commands may be running on it.
      const { connection } = await connectSsh(target);
      try {
        await connection.info();
      } finally {
        await connection.close();
      }
      return { status: "ok" };
    } catch (error) {
      const changed = error instanceof HostKeyChangedError;
      if (!changed && !(error instanceof HostKeyUnknownError)) return { status: "failed", error: whySsh(error) };
      return await scanKey(target).then(
        ({ fingerprints }) => ({ status: changed ? "changed_key" : "unknown_key", fingerprints }),
        (scanning) => ({ status: "failed", error: whySsh(scanning) }),
      );
    }
  }

  /** Trusts the key `checkSsh` showed (`fingerprints`), in place of any other, if that is still the server's. */
  async trustSsh(userId: string, id: string, fingerprints: readonly string[]): Promise<void> {
    const target = this.#target(userId, this.#ssh(userId, id));
    const now = await scanKey(target);
    if (now.fingerprints.length === 0 || now.fingerprints.join() !== fingerprints.join())
      throw clientError("The server’s key is not the one shown. Test the connection again.", "服务器密钥和刚才显示的不一样，请重新测试连接");
    const { acceptHostKey, forgetHostKey } = await piEnv();
    await forgetHostKey(target);
    await acceptHostKey(target, now.lines);
  }

  close(): void {
    for (const id of [...this.#opened.keys()]) this.#close(id);
  }

  /** The machine, connected, until `release`: some time after its last use the connection is closed. */
  async #hold(userId: string, machine: MachineInfo): Promise<{ readonly env: RemoteExecutionEnv; readonly release: () => void }> {
    const kept = this.#opened.get(machine.id);
    const opened = kept ?? { connection: this.#connect(userId, machine), uses: 0 };
    this.#opened.set(machine.id, opened);
    clearTimeout(opened.idle);
    opened.uses += 1;
    const release = () => {
      opened.uses -= 1;
      if (opened.uses === 0) opened.idle = setTimeout(() => this.#close(machine.id, opened), IDLE_MS).unref();
    };
    try {
      const { RemoteExecutionEnv } = await piEnv();
      const connection = await opened.connection;
      const { home } = await connection.info();
      return { env: new RemoteExecutionEnv({ connection, id: `machine:${machine.id}`, cwd: home }), release };
    } catch (error) {
      release();
      this.#close(machine.id, opened);
      // One that was open only says that it ended. Made anew it works, or says why not: a key that changed.
      if (kept) return await this.#hold(userId, machine);
      throw error;
    }
  }

  async #connect(userId: string, machine: MachineInfo): Promise<Connection> {
    const { Connection, connectSsh } = await piEnv();
    if (machine.kind === "ssh") return (await connectSsh(this.#target(userId, this.#ssh(userId, machine.id)))).connection;
    return new Connection({
      transport: async (token, events) => {
        const link = this.#links.get(machine.id);
        if (!link) throw new Error("it is offline");
        return link.serve(token, events);
      },
    });
  }

  #close(id: string, only?: Opened): void {
    const opened = this.#opened.get(id);
    if (!opened || (only && opened !== only)) return;
    clearTimeout(opened.idle);
    this.#opened.delete(id);
    void opened.connection.then((connection) => connection.close()).catch(() => undefined);
  }

  #target(userId: string, { id, address }: SshMachine): SshConnectOptions {
    const place = sshAddress(address);
    if (!place) throw new Error(`not an SSH address: ${address}`);
    return { ...place, hostKeyAlias: `gooko-${id}`, knownHostsFile: join(personDir(this.#options.home, userId), "known_hosts"), loginShell: true };
  }

  #ssh(userId: string, id: string): SshMachine {
    const machine = this.#isOwner(userId) ? this.#saved(userId).ssh.find((one) => one.id === id) : undefined;
    if (!machine) throw clientError("Server not found, or it has already been removed", "找不到这台服务器，或服务器已被移除");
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

/** The key a server shows now; its fingerprints as ssh-keygen says them, without the alias it is kept under. */
async function scanKey(target: SshConnectOptions): Promise<{ readonly lines: readonly string[]; readonly fingerprints: readonly string[] }> {
  const { lines, fingerprints } = await (await piEnv()).scanHostKey(target);
  // "256 SHA256:… gooko-… (ED25519)"
  return { lines, fingerprints: fingerprints.map((one) => one.replace(/^\d+ (\S+) .*\((.+)\)$/, "$2 $1")) };
}

/** Why SSH did not get there, in its own words when it said any (`stderr` of pi-env's `SshError`). */
function whySsh(error: unknown): string {
  const said = error instanceof Error && "stderr" in error ? String(error.stderr).trim() : "";
  return said || (error instanceof Error ? error.message : String(error));
}
