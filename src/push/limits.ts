// How often one device may be pushed (docs/guardrails/push-and-presence.md I7): alerts in bursts, and the silent syncs
// that clear what was read elsewhere and carry the app icon's count. Kept per device, in memory.

const BURST_WINDOW_MS = 60_000;
const BURST_LIMIT = 12;
const SILENT_SYNC_HOURLY_LIMIT = 10;

export class PushLimits {
  readonly #burstLog = new Map<string, number[]>();
  readonly #silentSyncLog = new Map<string, number[]>();
  readonly #silentSyncMinIntervalMs: number;

  constructor(silentSyncMinIntervalMs: number) {
    this.#silentSyncMinIntervalMs = silentSyncMinIntervalMs;
  }

  /** At most BURST_LIMIT alerts a minute to a device; true counts this one. */
  allowBurst(deviceId: string, now: number): boolean {
    const prev = (this.#burstLog.get(deviceId) ?? []).filter((ts) => now - ts < BURST_WINDOW_MS);
    if (prev.length >= BURST_LIMIT) {
      this.#burstLog.set(deviceId, prev);
      return false;
    }
    prev.push(now);
    this.#burstLog.set(deviceId, prev);
    return true;
  }

  /** When the device may have its next alert, if it is over the burst limit now (nothing is counted). */
  burstRetryAt(deviceId: string, now: number): number | undefined {
    const recent = (this.#burstLog.get(deviceId) ?? []).filter((ts) => now - ts < BURST_WINDOW_MS);
    if (recent.length < BURST_LIMIT) return undefined;
    return recent[recent.length - BURST_LIMIT]! + BURST_WINDOW_MS;
  }

  /** Whether a silent sync may go now: at most ten an hour, and the minimum interval apart (`retryInMs`: when it may). */
  silentSyncGate(deviceId: string, now: number): { readonly allowed: true } | { readonly allowed: false; readonly retryInMs?: number } {
    const hourAgo = now - 3_600_000;
    const prev = (this.#silentSyncLog.get(deviceId) ?? []).filter((ts) => ts >= hourAgo);
    this.#silentSyncLog.set(deviceId, prev);
    if (prev.length >= SILENT_SYNC_HOURLY_LIMIT) return { allowed: false };
    const latest = prev[prev.length - 1];
    if (latest !== undefined && now - latest < this.#silentSyncMinIntervalMs) {
      return { allowed: false, retryInMs: this.#silentSyncMinIntervalMs - (now - latest) };
    }
    return { allowed: true };
  }

  recordSilentSyncSent(deviceId: string, now: number): void {
    const hourAgo = now - 3_600_000;
    const prev = (this.#silentSyncLog.get(deviceId) ?? []).filter((ts) => ts >= hourAgo);
    prev.push(now);
    this.#silentSyncLog.set(deviceId, prev);
  }

  /** A device is gone (unregistered, disabled): what was counted for it goes too. */
  forget(deviceId: string): void {
    this.#silentSyncLog.delete(deviceId);
    this.#burstLog.delete(deviceId);
  }
}
