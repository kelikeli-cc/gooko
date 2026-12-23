// First-run setup's code, in a file of its own: most windows never need it. Fetched by the welcome page before it is
// wanted. Not React's `lazy`: that shows its fallback once even for code already here, and then holds it for 300 ms.
import { useEffect, useState } from "react";
import type { FirstRunSetup } from "./FirstRunSetup.tsx";

type Setup = typeof FirstRunSetup;
let loaded: Setup | undefined;

export async function loadSetup(): Promise<Setup> {
  loaded ??= (await import("./FirstRunSetup.tsx")).FirstRunSetup;
  return loaded;
}

/** The screen once its code is here; fetched as soon as it is `wanted`. */
export function useSetup(wanted: boolean): Setup | undefined {
  const [, setReady] = useState(false);
  const [failure, setFailure] = useState<unknown>();
  useEffect(() => {
    if (wanted && !loaded) loadSetup().then(() => setReady(true), setFailure);
  }, [wanted]);
  // To the error boundary, as `lazy` does.
  if (failure) throw failure;
  return loaded;
}
