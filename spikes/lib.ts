// Shared by the spikes: the model they use, and a record of pass / fail.
export const MODEL = process.env.GOOKO_P0_MODEL ?? "anthropic/claude-sonnet-5-5";

const results: { name: string; ok: boolean; detail: string }[] = [];

export function check(name: string, ok: boolean, detail = ""): void {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  — ${detail}` : ""}`);
}

export function summary(): void {
  const failed = results.filter((result) => !result.ok);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  if (failed.length) process.exitCode = 1;
}
