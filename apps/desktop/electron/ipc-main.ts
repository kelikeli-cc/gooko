// The main process's side of the IPC contract (ipc-contract.ts): handlers are registered by channel through these, so
// each one's arguments and answer are checked against what the preload sends and the window expects.
import type { IpcEventMap, IpcInvokeMap, IpcSendMap } from "./ipc-contract.ts";

/** What a handler may know of who called: enough to tell Gooko's own top-level page from anything else. */
export interface IpcSenderEvent {
  readonly sender: { readonly mainFrame?: unknown };
  readonly senderFrame?: { readonly url: string } | null;
}

/** Whether a call came from Gooko's own page in its own window; every privileged handler asks first. */
export type Trusted = (event: IpcSenderEvent) => boolean;

/** The part of Electron's `ipcMain` the main process uses (a test passes a recorder). */
export interface IpcRegistrar {
  handle(channel: string, listener: (event: IpcSenderEvent, ...args: unknown[]) => unknown): void;
  on(channel: string, listener: (event: IpcSenderEvent, ...args: unknown[]) => void): void;
}

/** What comes from the window is not to be believed: a handler gets as many arguments as the contract says, each unknown. */
type Unchecked<A extends readonly unknown[]> = { [I in keyof A]: unknown };

export type IpcInvokeHandlers = {
  [K in keyof IpcInvokeMap]: (
    event: IpcSenderEvent,
    ...args: Unchecked<IpcInvokeMap[K]["args"]>
  ) => IpcInvokeMap[K]["result"] | Promise<IpcInvokeMap[K]["result"]>;
};
export type IpcSendHandlers = { [K in keyof IpcSendMap]: (event: IpcSenderEvent, ...args: Unchecked<IpcSendMap[K]>) => void };
export type IpcChannel = keyof IpcInvokeMap | keyof IpcSendMap;

/** Answers `ipcRenderer.invoke` on these channels; returns them for `requireEveryChannel`. */
export function handleIpc<K extends keyof IpcInvokeMap>(ipcMain: Pick<IpcRegistrar, "handle">, handlers: Pick<IpcInvokeHandlers, K>): K[] {
  const channels = Object.keys(handlers) as K[];
  for (const channel of channels) ipcMain.handle(channel, handlers[channel]);
  return channels;
}

/** Listens to `ipcRenderer.send` on these channels; returns them for `requireEveryChannel`. */
export function onIpc<K extends keyof IpcSendMap>(ipcMain: Pick<IpcRegistrar, "on">, handlers: Pick<IpcSendHandlers, K>): K[] {
  const channels = Object.keys(handlers) as K[];
  for (const channel of channels) ipcMain.on(channel, handlers[channel]);
  return channels;
}

/**
 * The compiler's check that nothing the preload calls is left unanswered: it accepts the channels every module
 * registered only when they are all of the contract's, and names the missing ones otherwise.
 */
export function requireEveryChannel<C extends IpcChannel>(
  channels: readonly C[] & ([IpcChannel] extends [C] ? unknown : { readonly unanswered: Exclude<IpcChannel, C> }),
): readonly C[] {
  return channels;
}

/** Pushes an event to a window, with the payload its channel carries. */
export function sendIpcEvent<K extends keyof IpcEventMap>(
  target: { send(channel: string, ...args: unknown[]): void },
  channel: K,
  ...payload: IpcEventMap[K]
): void {
  target.send(channel, ...payload);
}

interface EventSender {
  isDestroyed(): boolean;
  send(channel: string, ...args: unknown[]): void;
}

function isEventSender(sender: object): sender is EventSender {
  return "isDestroyed" in sender && typeof sender.isDestroyed === "function" && "send" in sender && typeof sender.send === "function";
}

/** Pushes an event to the window a call came from, unless it is gone. */
export function answerIpcEvent<K extends keyof IpcEventMap>(sender: object, channel: K, ...payload: IpcEventMap[K]): void {
  if (isEventSender(sender) && !sender.isDestroyed()) sendIpcEvent(sender, channel, ...payload);
}
