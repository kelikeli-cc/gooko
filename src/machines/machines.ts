// The computers a person's agents may work on besides the one Gooko runs on: their own, which come to the server through
// their Gooko app (link.ts). The work itself, commands and files, is pi-env's: a small daemon on that computer, started
// when it is needed. A call names its machine, and one that cannot be reached fails: nothing meant for it ever runs elsewhere.
import type { Connection, RemoteExecutionEnv } from "@earendil-works/pi-env";
import type { WebSocket } from "ws";
import type { GookoHome } from "../home.ts";
import type { MachineInfo } from "../protocol.ts";
import { loadPersonSettings, savePersonSettings } from "../settings.ts";
import type { Store } from "../store.ts";
import { MachineLink } from "./link.ts";
import { sameName } from "./saved.ts";

/** Read when a machine is first used: most servers never need it. */
const piEnv = () => import("@earendil-works/pi-env");

const IDLE_MS = 10 * 60_000;

interface Opened {
  readonly connection: Promise<Connection>;
  uses: number;
  idle?: NodeJS.Timeout;
}

interface MachinesOptions {
  readonly home: GookoHome;
  readonly store: Pick<Store, "listDevices" | "listConversations">;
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
    const devices = this.#devices(userId);
    const own = this.#options.store
      .listDevices(userId)
      .filter(({ id, revokedAt }) => !revokedAt && devices.includes(id))
      .map(({ id, name }): MachineInfo => ({ id, name, online: this.#links.get(id)?.open === true }));
    // An agent asks for a machine by its name: two that share one are told apart.
    const taken = new Set<string>();
    return own.map((machine) => {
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
    if (this.#devices(userId).includes(id)) this.#changed(userId);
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
    if (!machine.online)
      throw new Error(
        `${machine.name} is offline: it has to be awake with the Gooko app open. Nothing was done, there or anywhere else. Tell your person, and do not do it on another machine instead.`,
      );
    const { env, release } = await this.#hold(machine).catch((error: Error) => {
      throw new Error(`${machine.name} could not be reached: ${error.message}. Nothing was done, there or anywhere else.`);
    });
    try {
      return await work(env);
    } finally {
      release();
    }
  }

  close(): void {
    for (const id of [...this.#opened.keys()]) this.#close(id);
  }

  /** The machine, connected, until `release`: some time after its last use the connection is closed. */
  async #hold(machine: MachineInfo): Promise<{ readonly env: RemoteExecutionEnv; readonly release: () => void }> {
    const kept = this.#opened.get(machine.id);
    const opened = kept ?? { connection: this.#connect(machine), uses: 0 };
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
      // One that was open only says that it ended. Made anew it works, or says why not.
      if (kept) return await this.#hold(machine);
      throw error;
    }
  }

  async #connect(machine: MachineInfo): Promise<Connection> {
    const { Connection } = await piEnv();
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

  /** Their devices whose app lets their agents in. */
  #devices(userId: string): readonly string[] {
    return loadPersonSettings(this.#options.home, userId).machines.devices;
  }

  /** The machines of a person's agents are others now, or are named differently. A scheduled run has none. */
  #changed(userId: string): void {
    for (const row of this.#options.store.listConversations()) {
      if (row.userId === userId && row.kind !== "run") void this.#options.recycle(row.id).catch(() => undefined);
    }
  }

  #keepDevice({ id, userId }: { readonly id: string; readonly userId: string }, on: boolean): void {
    const devices = this.#devices(userId);
    if (devices.includes(id) === on) return;
    savePersonSettings(this.#options.home, userId, { machines: { devices: on ? [...devices, id] : devices.filter((one) => one !== id) } });
    this.#changed(userId);
  }
}
