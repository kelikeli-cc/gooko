// One line of a proxy connection test: whether the host reached the service, and when that was without the proxy
// (GitHub while the proxy is for conversations only), that it was.

import type { ProxyCheckResult } from "../../../../../src/shared/rpc-results.ts";
import type { Translate } from "../../i18n.ts";

export function proxyCheckText(t: Translate, r: ProxyCheckResult): string {
  if (r.direct) return r.ok ? t("settings.httpProxyReachableDirect", { name: r.name, ms: r.ms }) : t("settings.httpProxyUnreachableDirect", { name: r.name });
  return r.ok ? t("settings.httpProxyReachable", { name: r.name, ms: r.ms }) : t("settings.httpProxyUnreachable", { name: r.name });
}
