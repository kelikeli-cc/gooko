// One sign-in to a model provider (`model_auth`), from its start to its models being in: the server runs Pi's login,
// this polls it, opens the provider's page and sends the answers. ModelLoginDialog and first-run setup show it.

import { type FormEvent, useEffect, useRef, useState } from "react";
import type { GookoClient } from "../../client.ts";
import { useHostPlace } from "../../hostPlace.ts";
import { type LoginMethod, type LoginStep, loginEnded, loginStep, mayBeBlank, ownWay } from "./loginFlow.ts";
import type { ModelAuthList, ModelLoginView, ModelProvider } from "./modelAuthTypes.ts";
import { errorText } from "./queries.ts";

export const openPage = (url: string) => window.open(url, "_blank", "noopener,noreferrer");

export interface ModelLoginFlow {
  readonly provider?: ModelProvider;
  readonly method?: LoginMethod;
  readonly login?: ModelLoginView;
  readonly step: LoginStep;
  /** The app runs on the host, so the browser it opens can come back by itself. */
  readonly onHost: boolean;
  /** The host's name, for what has to be done there. */
  readonly host: string;
  readonly answer: string;
  readonly busy: boolean;
  /** Why it did not start, or an answer was refused. */
  readonly error: string;
  readonly canSubmit: boolean;
  setAnswer(value: string): void;
  start(provider: ModelProvider, method: LoginMethod): void;
  /** The same provider and way again. */
  retry(): void;
  submit(event?: FormEvent, value?: string): void;
  /** Ends a sign-in under way and forgets the provider. */
  reset(): void;
  /** Before the view goes: ends one under way; one already saved is told at once. */
  leave(): void;
}

/** `first`: the provider and way already picked where this opened; its sign-in starts right away. */
export function useModelLogin(
  client: GookoClient,
  onSignedIn: (provider: string) => void,
  first?: { readonly provider: ModelProvider; readonly method: LoginMethod },
): ModelLoginFlow {
  const { isLocal: onHost, host } = useHostPlace(client);
  const [provider, setProvider] = useState(first?.provider);
  const [method, setMethod] = useState(first?.method);
  const [login, setLogin] = useState<ModelLoginView>();
  const [answer, setAnswer] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const loginRef = useRef<ModelLoginView | undefined>(undefined);
  loginRef.current = login;
  const closedRef = useRef(false);
  /** Logins the caller was told are done: when their models are in, or when left before. */
  const toldRef = useRef(new Set<string>());
  const signedInRef = useRef(onSignedIn);
  signedInRef.current = onSignedIn;
  const tell = ({ loginId, provider: signedInTo }: ModelLoginView) => {
    if (toldRef.current.has(loginId)) return;
    toldRef.current.add(loginId);
    signedInRef.current(signedInTo);
  };
  const cancel = (view: ModelLoginView | undefined) => {
    if (!view || loginEnded(view.state)) return;
    void client
      .request<ModelLoginView>("model_auth", { action: "cancel", loginId: view.loginId })
      // Too late to stop it: the sign-in is saved, so the caller hears of it.
      .then((ended) => ended.state === "done" && tell(ended))
      .catch(() => undefined);
  };
  /** Left before the models were in: the caller hears of the login again once they are. */
  const tellLater = async ({ loginId, provider: signedInTo }: ModelLoginView) => {
    // The server gives up on the list after 15 s.
    for (let asked = 0; asked < 20; asked++) {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      const view = await client.request<ModelLoginView>("model_auth", { action: "status", loginId }).catch(() => undefined);
      if (!view?.refreshing) return signedInRef.current(signedInTo);
    }
  };
  // The view goes (Back, close, another page): the login ends on the server too, and one already saved is told at once,
  // with the models there are.
  const leave = () => {
    closedRef.current = true;
    const left = loginRef.current;
    cancel(left);
    if (left?.state !== "done" || toldRef.current.has(left.loginId)) return;
    tell(left);
    if (left.refreshing) void tellLater(left);
  };
  // Set again on mount, as StrictMode runs the cleanup once in development.
  // biome-ignore lint/correctness/useExhaustiveDependencies: on unmount only
  useEffect(() => {
    closedRef.current = false;
    return leave;
  }, []);

  // Each start and each step back: a start that answers after the person went back is cancelled.
  const startRef = useRef(0);
  /** The sign-in page this login opened. */
  const openedRef = useRef<string>(undefined);
  const start = async (target: ModelProvider, how: LoginMethod) => {
    const attempt = ++startRef.current;
    setProvider(target);
    setMethod(how);
    setLogin(undefined);
    setBusy(true);
    setError("");
    setAnswer("");
    openedRef.current = undefined;
    try {
      const started = await client.request<ModelLoginView>("model_auth", { action: "start", provider: target.id, method: how });
      if (closedRef.current || attempt !== startRef.current) cancel(started);
      else setLogin(started);
    } catch (reason) {
      if (attempt === startRef.current) setError(errorText(reason));
    } finally {
      if (attempt === startRef.current) setBusy(false);
    }
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: once, for what it opened with
  useEffect(() => {
    if (first) void start(first.provider, first.method);
  }, []);

  const reset = () => {
    startRef.current += 1;
    cancel(loginRef.current);
    setLogin(undefined);
    setBusy(false);
    setError("");
    setAnswer("");
    setProvider(undefined);
    setMethod(undefined);
  };

  const loginId = login?.loginId;
  // Polled until the provider's model list is fetched too (`refreshing` after the credential is saved).
  const polling = login !== undefined && (!loginEnded(login.state) || login.refreshing === true);
  useEffect(() => {
    if (!loginId || !polling) return;
    let live = true;
    let inFlight = false;
    const timer = setInterval(() => {
      if (inFlight) return;
      inFlight = true;
      void client
        .request<ModelLoginView>("model_auth", { action: "status", loginId })
        .then((next) => live && setLogin(next))
        // Asking failed: if the login is gone on the server (it restarted, or another login replaced it), stop asking;
        // a dropped connection is asked again. A login already done stays done.
        .catch(async (reason) => {
          const list = await client.request<ModelAuthList>("model_auth", { action: "list" }).catch(() => undefined);
          if (!live || !list || list.login?.loginId === loginId) return;
          setLogin(
            (prev) =>
              prev && (prev.state === "done" ? { ...prev, refreshing: false } : { ...prev, state: "error", refreshing: false, error: errorText(reason) }),
          );
        })
        .finally(() => {
          inFlight = false;
        });
    }, 1000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [client, loginId, polling]);

  const settled = login?.state === "done" && !login.refreshing;
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per finished login, with its models fetched
  useEffect(() => {
    if (settled) tell(login);
  }, [settled]);

  const submit = async (event?: FormEvent, value = answer) => {
    event?.preventDefault();
    const prompt = login?.prompt;
    if (!login || !prompt || busy || (!value.trim() && !mayBeBlank(prompt))) return;
    // An answer that comes back after the person went back is dropped.
    const attempt = startRef.current;
    setBusy(true);
    setError("");
    try {
      const next = await client.request<ModelLoginView>("model_auth", { action: "answer", loginId: login.loginId, promptId: prompt.id, value });
      if (closedRef.current || attempt !== startRef.current) {
        // Back came too late to stop it: the sign-in is saved, so the caller still hears of it.
        if (next.state === "done") tell(next);
        return;
      }
      setLogin(next);
      setAnswer("");
    } catch (reason) {
      if (attempt !== startRef.current) return;
      setError(errorText(reason));
      // Nobody was asked this one, so nobody can answer it again: the login ends, and is tried again from the start.
      if (prompt.type === "select" && value === ownWay(prompt, onHost)) {
        cancel(login);
        setLogin(undefined);
      }
    } finally {
      if (attempt === startRef.current) setBusy(false);
    }
  };

  // How to sign in is not a question for a person when where they sit answers it.
  const way = ownWay(login?.prompt, onHost);
  const wayFor = way && login?.prompt ? `${login.loginId}:${login.prompt.id}` : undefined;
  const answeredRef = useRef<string>(undefined);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per question
  useEffect(() => {
    if (!wayFor || busy || answeredRef.current === wayFor) return;
    answeredRef.current = wayFor;
    void submit(undefined, way);
  }, [wayFor, busy]);

  // They picked the account, so its page opens by itself, once; when they are done there, this window comes back.
  const page = login && !loginEnded(login.state) ? login.authUrl : undefined;
  useEffect(() => {
    if (!page || openedRef.current === page) return;
    openedRef.current = page;
    openPage(page);
  }, [page]);
  const signedIn = login?.state === "done";
  useEffect(() => {
    if (!signedIn || !openedRef.current) return;
    openedRef.current = undefined;
    window.gooko?.comeForward?.();
  }, [signedIn]);

  const now = loginStep(login, onHost);
  return {
    provider,
    method,
    login,
    // Not started, or the way in refused: nothing is on its way any more.
    step: error && now === "connecting" ? "failed" : now,
    onHost,
    host,
    answer,
    busy,
    error,
    canSubmit: answer.trim() !== "" || mayBeBlank(login?.prompt),
    setAnswer: (value) => {
      setAnswer(value);
      if (error) setError("");
    },
    start: (target, how) => void start(target, how),
    retry: () => provider && method && void start(provider, method),
    submit: (event, value) => void submit(event, value),
    reset,
    leave,
  };
}
