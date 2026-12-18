// `window.gooko`, as the Electron preload builds it (electron/preload.ts) from the contract it shares with the main
// process (electron/ipc-contract.ts). No Node, no tokens.
import type { DesktopBridge } from "../electron/ipc-contract.ts";

export type Bridge = DesktopBridge;

declare global {
  interface Window {
    gooko?: Bridge;
  }
}
