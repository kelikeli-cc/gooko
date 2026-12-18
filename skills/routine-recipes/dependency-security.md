# Recipe: Dependency Security Watch

Monitor a project's lockfile and GitHub Dependabot alerts for newly introduced high or critical vulnerabilities, filtering out non-exploitable dev-only noise before notifying.

## When to Use / Skip

- **Use** for actively maintained repositories with a lockfile (`pnpm-lock.yaml`, `package-lock.json`, `yarn.lock`, `bun.lock`, `Cargo.lock`, `uv.lock`) or GitHub Dependabot enabled.
- **Skip** for scratch repos without lockfiles or archived libraries.
- **Needs** the project's own package manager (`pnpm`, `npm`, …) for its audit; the Dependabot part also needs the GitHub CLI (`gh`), signed in, and is left out without it. Say which part is missing when you show the dry run.

## Defaults

- **Cadence**: twice weekly (`0 9 * * 1,4`) or weekly (`0 9 * * 1`).
- **Delivery**: `findings` (`notify_owner` only on actionable risk, leaving `wake` off and `time_sensitive` unset unless a critical runtime exposure is actively exploited, in which case pass `time_sensitive: true` with a concrete `reason`).

## Reference `precheck_script`

Adapt to the repository's actual lockfile and GitHub slug (keep within 30 seconds). Note that `pnpm audit` / `npm audit` exit non-zero when advisories exist, so capture their JSON output and validate it explicitly rather than letting `pipefail` abort on findings:

```bash
#!/bin/bash
set -euo pipefail
export LC_ALL=C # sort and comm must agree on the order

# Adapt the audit command to the project's lockfile (pnpm / npm / cargo / uv).
# Emit a canonical sorted list of high|critical advisories into a temp file.
tmp=$(mktemp)
trap 'rm -f "$tmp"' EXIT

if [ -f pnpm-lock.yaml ]; then
  raw=$(pnpm audit --audit-level=high --json 2>/dev/null) || true
  printf '%s' "$raw" | node -e '
    let s = ""; process.stdin.on("data", c => s += c).on("end", () => {
      try {
        const d = JSON.parse(s);
        if (d.error) process.exit(1);
        const adv = Object.values(d.advisories || {});
        const lines = adv
          .filter(a => a.severity === "high" || a.severity === "critical")
          .map(a => `${a.severity}:${a.module_name}:${a.id}:${a.patched_versions || ""}`)
          .sort();
        if (lines.length) console.log(lines.join("\n"));
      } catch { process.exit(1); }
    });
  ' > "$tmp"
elif [ -f package-lock.json ]; then
  raw=$(npm audit --audit-level=high --json 2>/dev/null) || true
  printf '%s' "$raw" | node -e '
    let s = ""; process.stdin.on("data", c => s += c).on("end", () => {
      try {
        const d = JSON.parse(s);
        if (d.error) process.exit(1);
        const vulns = Object.values(d.vulnerabilities || {});
        const lines = vulns
          .filter(v => v.severity === "high" || v.severity === "critical")
          .map(v => `${v.severity}:${v.name}:${v.range || ""}`)
          .sort();
        if (lines.length) console.log(lines.join("\n"));
      } catch { process.exit(1); }
    });
  ' > "$tmp"
else
  # No audit command for this lockfile yet: fail instead of reporting "nothing found".
  echo "dependency-security: add the audit command for this project's lockfile" >&2
  exit 1
fi

# Optionally append Dependabot alerts if gh is authenticated and repo is on GitHub:
# gh api "repos/acme/app/dependabot/alerts?state=open&severity=high,critical" \
#   --jq '.[] | "dependabot:\(.number):\(.security_advisory.severity):\(.dependency.package.name)"' 2>/dev/null >> "$tmp" || true

sort -u "$tmp" -o "$tmp"
cp "$tmp" "$GOOKO_CURSOR_NEXT"

if [ ! -s "$tmp" ]; then
  # Nothing high/critical; exit 2 commits cursor.next so resolved alerts clear the baseline.
  exit 2
fi

if [ -f "$GOOKO_CURSOR" ]; then
  added=$(comm -13 "$GOOKO_CURSOR" "$GOOKO_CURSOR_NEXT")
  if [ -z "$added" ]; then
    # Unchanged or only resolved alerts; commit cursor.next quietly without waking the model.
    exit 2
  fi
  echo "New high/critical dependency advisories:"
  printf '%s\n' "$added"
else
  echo "High/critical dependency advisories:"
  cat "$GOOKO_CURSOR_NEXT"
fi
```

## Reference `prompt`

```text
Review the dependency advisories in <precheck-output> for this project (read-only).

Rules:
- Read project notes if listed in your brief, plus package.json / lockfile / Cargo.toml, to see whether each affected package is actually in a runtime/production path or only a dev/build tool.
- Ignore advisories with no reachable exposure or already mitigated per project notes; do not edit lockfiles or push changes.
- Only if there is an actionable high/critical risk, call `notify_owner` (leave `wake` off; set `time_sensitive: true` with `reason` only for an actively exploited runtime exposure) with: affected package & severity, whether it is runtime or dev-only, exact upgrade/mitigation command, and a suggestion to open a coding session if needed.
- If all items are false positives or dev-only noise, finish quietly without calling `notify_owner`.
```
