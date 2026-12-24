// What is kept of a person's machines (in their settings, src/settings.ts).

export interface SshMachine {
  readonly id: string;
  readonly name: string;
  readonly address: string;
}

export interface SavedMachines {
  /** Their devices whose app lets their agents in. */
  readonly devices: readonly string[];
  readonly ssh: readonly SshMachine[];
}

export function savedMachines(raw: unknown): SavedMachines {
  const { devices, ssh } = (raw && typeof raw === "object" ? raw : {}) as { readonly devices?: unknown; readonly ssh?: unknown };
  return {
    devices: Array.isArray(devices) ? devices.filter((id): id is string => typeof id === "string") : [],
    ssh: Array.isArray(ssh)
      ? ssh.flatMap((one: Partial<SshMachine> | null) =>
          typeof one?.id === "string" && typeof one.name === "string" && typeof one.address === "string" && sshAddress(one.address)
            ? [{ id: one.id, name: one.name, address: one.address }]
            : [],
        )
      : [],
  };
}

/** Names are compared as they are read: macOS writes "Alice’s Mac", a model or a person "alice's mac". */
export const sameName = (name: string) => name.trim().toLowerCase().replaceAll("’", "'");

/** `host`, `user@host`, `host:22` or an alias of the SSH configuration. Nothing in it can be read as an option of `ssh`. */
export function sshAddress(text: string): { readonly host: string; readonly user?: string; readonly port?: number } | undefined {
  const parts = /^(?:(?<user>[\w.][\w.-]*)@)?(?<host>[\w.][\w.-]*|\[[0-9a-fA-F:.]+\])(?::(?<port>\d{1,5}))?$/.exec(text.trim())?.groups;
  if (!parts?.host) return undefined;
  const port = parts.port === undefined ? undefined : Number(parts.port);
  if (port !== undefined && (port < 1 || port > 65_535)) return undefined;
  return { host: parts.host.replace(/^\[|\]$/g, ""), ...(parts.user ? { user: parts.user } : {}), ...(port ? { port } : {}) };
}
