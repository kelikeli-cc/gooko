// What the settings pages ask the server for, by TanStack Query key. Each page uses its own `useQuery`; the ones two
// places share (the settings snapshot, the host's automation status) are defined here whole.
import { noop, type QueryClient, queryOptions, useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import type { RequestMethod } from "../../../../../src/protocol.ts";
import type { SetupStatus } from "../../../../../src/setup/types.ts";
import type { AutomationStatusResponse, GookoClient } from "../../client.ts";
import type { ModelAuthList } from "./modelAuthTypes.ts";
import type { SettingsSnapshot } from "./types.ts";

export const settingsKeys = {
  snapshot: ["settings", "snapshot"],
  automation: ["settings", "automation"],
  macApps: ["settings", "mac-apps"],
  macAppIcons: ["settings", "mac-app-icons"],
  secrets: ["settings", "secrets"],
  skills: ["settings", "skills"],
  routines: ["settings", "routines"],
  /** Followed by the routine's id. */
  routineRuns: ["settings", "routine-runs"],
  members: ["settings", "members"],
  modelAuth: ["settings", "model-auth"],
  models: ["settings", "models"],
  serverUpdate: ["settings", "server-update"],
  setup: ["settings", "setup"],
  doctor: ["settings", "doctor"],
  dataExport: ["settings", "data-export"],
  /** The computers this person's assistants may use, and whether this one is (kept by the app, not the server). */
  machines: ["settings", "machines"],
  machineAccess: ["settings", "machine-access"],
  /** How the server on this Mac was installed. */
  localInstall: ["settings", "local-install"],
  /** This Mac's own desktop notifications switch (kept by the app, not the server). */
  desktopNotifications: ["settings", "desktop-notifications"],
} as const;

export const snapshotQuery = (client: GookoClient) =>
  queryOptions({
    queryKey: settingsKeys.snapshot,
    queryFn: () => client.request<SettingsSnapshot>("get_settings"),
  });

export const modelAuthQuery = (client: GookoClient) =>
  queryOptions({
    queryKey: settingsKeys.modelAuth,
    queryFn: () => client.request<ModelAuthList>("model_auth", { action: "list" }),
  });

export const setupQuery = (client: GookoClient) =>
  queryOptions({
    queryKey: settingsKeys.setup,
    queryFn: () => client.request<SetupStatus>("setup_status"),
  });

/**
 * Asks ahead, when Settings opens, for what pages show above other content: so the first visit to them lays out
 * whole instead of growing when the answer lands. Failures are left for the page itself to show.
 */
export function prefetchSettings(queryClient: QueryClient, client: GookoClient): void {
  void queryClient.query(snapshotQuery(client)).catch(noop);
  if (client.selfInfo?.user.role === "owner") void queryClient.query(setupQuery(client)).catch(noop);
}

export const automationQuery = (client: GookoClient) =>
  queryOptions({
    queryKey: settingsKeys.automation,
    queryFn: () => client.request<AutomationStatusResponse>("get_automation_status"),
  });

/** An automation request that answers with the whole status (saving a switch, opening or stopping the browser). */
export function useAutomationAction<P extends Record<string, unknown>>(
  client: GookoClient,
  method: Extract<RequestMethod, "save_automation_settings" | "browser_open_login" | "browser_stop" | "computer_install" | "computer_grant">,
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (params: P) => client.request<AutomationStatusResponse>(method, params),
    scope: { id: "automation" },
    onSuccess: (status) => {
      queryClient.setQueryData(settingsKeys.automation, status);
      void queryClient.cancelQueries({ queryKey: settingsKeys.automation });
    },
  });
}

export const errorText = (reason: unknown) => (reason instanceof Error ? reason.message : String(reason));

/** Tells `onError` of each failure while the page is open, once (not of one left from an earlier visit). */
export function useQueryErrorNotice(query: { readonly error: unknown; readonly errorUpdatedAt: number }, onError: (message: string) => void) {
  const seenRef = useRef(query.errorUpdatedAt);
  useEffect(() => {
    if (!query.error || query.errorUpdatedAt <= seenRef.current) return;
    seenRef.current = query.errorUpdatedAt;
    onError(errorText(query.error));
  }, [query.error, query.errorUpdatedAt, onError]);
}
