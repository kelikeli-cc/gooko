// The filter between a background command that uses secrets and its log (src/jobs/jobs.ts): what the command prints
// reaches the file with those secrets redacted, as `run_with_secrets` returns its output (src/vault/exec.ts). The
// values come from its own environment, which the command shares; GOOKO_JOB_SECRETS names them.
//
//   node redact-log.ts            stdin: the command's output; stdout: the log
//
// A line goes out once it ends (a newline or a carriage return, so progress lines keep coming); a long one without an
// end goes out redacted but for its last part, which may hold the start of a secret that the next chunk completes.
// With a secret of several lines, nothing goes out by lines: only all but that last part, so a secret is always
// redacted whole.
import { redactSecrets } from "../vault/exec.ts";

const names = (process.env.GOOKO_JOB_SECRETS ?? "").split(",").filter(Boolean);
const secrets = names.flatMap((name) => (process.env[name] ? [{ name, value: process.env[name]! }] : []));
/** As long as the longest form of a secret redactSecrets looks for (raw, URL-encoded, Base64, JSON-escaped). */
const KEEP = Math.max(
  64,
  ...secrets.map((s) => {
    const v = s.value.trim();
    return Math.max(v.length, encodeURIComponent(v).length, Buffer.from(v).toString("base64").length, JSON.stringify(v).length);
  }),
);
const MULTILINE = secrets.some((s) => /[\r\n]/.test(s.value.trim()));
const FLUSH_AT = (MULTILINE ? 4 * 1024 : 64 * 1024) + KEEP;

let pending = "";
const redact = (text: string) => redactSecrets(text, secrets).text;
const write = (text: string) => {
  if (text) process.stdout.write(redact(text));
};

process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk: string) => {
  pending += chunk;
  const end = MULTILINE ? -1 : Math.max(pending.lastIndexOf("\n"), pending.lastIndexOf("\r"));
  if (end >= 0) {
    write(pending.slice(0, end + 1));
    pending = pending.slice(end + 1);
  }
  if (pending.length > FLUSH_AT) {
    // Whole secrets in it are gone; one cut off at its end stays raw in what is kept, to be redacted with the rest.
    const redacted = redact(pending);
    process.stdout.write(redacted.slice(0, redacted.length - KEEP));
    pending = redacted.slice(redacted.length - KEEP);
  }
});
process.stdin.on("end", () => write(pending));
