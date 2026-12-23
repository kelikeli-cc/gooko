// What the agents call the machine Gooko runs on: a Mac, or a server without the app (docs/server.md).
const mac = process.platform === "darwin";

export const THIS_MACHINE = mac ? "this Mac" : "this Linux computer";
/** On a server, the person's own devices are elsewhere: a file on their desktop is not here. */
export const MACHINE_ACCESS = mac
  ? "this Mac"
  : "this Linux computer, a server your person reaches from their own devices (what is on those devices is not here),";
