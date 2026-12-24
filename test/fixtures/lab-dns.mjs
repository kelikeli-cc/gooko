// Loaded into an agent's process (`NODE_OPTIONS`) by the proxy tests: every host name is this computer. A request that
// leaves without the proxy reaches the test's own listener (logging-proxy.ts `DirectRoute`), and nobody else's.
import dns from "node:dns";
import { syncBuiltinESMExports } from "node:module";
import { isIP } from "node:net";

const { lookup } = dns;
const here = { address: "127.0.0.1", family: 4 };
const known = (name) => !name || name === "localhost" || isIP(name) !== 0;

dns.lookup = (name, options, done) => {
  if (known(name)) return lookup(name, options, done);
  const callback = typeof options === "function" ? options : done;
  const all = typeof options === "object" && options?.all;
  process.nextTick(() => (all ? callback(null, [here]) : callback(null, here.address, here.family)));
};
const promised = dns.promises.lookup;
dns.promises.lookup = async (name, options) => (known(name) ? promised(name, options) : options?.all ? [here] : here);
syncBuiltinESMExports();
