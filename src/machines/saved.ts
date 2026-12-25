// What is kept of a person's machines (in their settings, src/settings.ts).

export interface SavedMachines {
  /** Their devices whose app lets their agents in. */
  readonly devices: readonly string[];
}

export function savedMachines(raw: unknown): SavedMachines {
  const { devices } = (raw && typeof raw === "object" ? raw : {}) as { readonly devices?: unknown };
  return { devices: Array.isArray(devices) ? devices.filter((id): id is string => typeof id === "string") : [] };
}

/** Names are compared as they are read: macOS writes "Alice’s Mac", a model or a person "alice's mac". */
export const sameName = (name: string) => name.trim().toLowerCase().replaceAll("’", "'");
