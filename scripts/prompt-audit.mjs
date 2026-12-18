#!/usr/bin/env node
// Audits Gooko's assistant-facing prompts across the repository and (optionally) one person's live GOOKO_HOME.
// Read-only: never modifies files, never reads other users' directories, never prints secrets.
//
// Usage:
//   node scripts/prompt-audit.mjs
//   node scripts/prompt-audit.mjs --home ~/.gooko --user <userId>
//   node scripts/prompt-audit.mjs --home ~/.gooko --user <userId> --json --strict

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs as parseCliArgs } from "node:util";

const REPO_ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));

const BUDGETS = {
  userMdLines: 60,
  userMdChars: 3000,
  mainAgentsBytes: 2000,
  mainSoulBytes: 2000,
  assistantAgentsBytes: 1000,
  assistantSoulBytes: 2500,
  skillBytes: 16_000,
};

const FORBIDDEN_ROLE_WORDS = /主人|主助手|辅助手|副助手|专家助手|\b(?:the owner|(?:main|primary|specialist) assistants?)\b/i;
const HARDCODED_FIELD_RE = /\bcustomfield_\d+\b/;
const UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i;

function parseArgs(argv) {
  const { values } = parseCliArgs({
    args: argv,
    options: {
      home: { type: "string" },
      user: { type: "string" },
      json: { type: "boolean", default: false },
      strict: { type: "boolean", default: false },
    },
  });
  return {
    home: values.home?.replace(/^~(?=\/|$)/, homedir()),
    userId: values.user,
    json: Boolean(values.json),
    strict: Boolean(values.strict),
  };
}

function listSkillFiles(rootDir) {
  if (!existsSync(rootDir)) return [];
  const out = [];
  for (const entry of readdirSync(rootDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === "node_modules" || entry.name.startsWith(".")) continue;
    const skillPath = join(rootDir, entry.name, "SKILL.md");
    if (existsSync(skillPath)) {
      const stat = statSync(skillPath);
      out.push({ name: entry.name, path: skillPath, bytes: stat.size });
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

function measureFile(filePath, label) {
  if (!existsSync(filePath)) return null;
  const text = readFileSync(filePath, "utf8");
  return {
    label,
    path: filePath,
    bytes: Buffer.byteLength(text, "utf8"),
    chars: text.length,
    lines: text.split("\n").length,
    text,
  };
}

function checkForbiddenNames(file, findings) {
  const hits = [];
  file.text.split("\n").forEach((line, idx) => {
    if (FORBIDDEN_ROLE_WORDS.test(line)) {
      hits.push(`L${idx + 1}: ${line.trim().slice(0, 100)}`);
    }
  });
  if (hits.length > 0) {
    findings.push({
      severity: "error",
      scope: file.label,
      code: "forbidden_role_word",
      message: `Uses role words forbidden by NAMING_RULE (${hits.length} line(s), e.g. ${hits[0]})`,
    });
  }
}

function checkAlwaysOnAntiPatterns(file, findings) {
  if (HARDCODED_FIELD_RE.test(file.text)) {
    findings.push({
      severity: "warn",
      scope: file.label,
      code: "hardcoded_field_id",
      message: "Contains hardcoded customfield_* IDs in an always-on prompt; move ticket schemas to an on-demand skill",
    });
  }
  if (UUID_RE.test(file.text)) {
    findings.push({
      severity: "warn",
      scope: file.label,
      code: "hardcoded_uuid",
      message: "Contains raw UUID(s) in an always-on prompt; move task-specific IDs to a skill or memory/ topic file",
    });
  }
}

function auditRepo(findings, inventory) {
  const repoFiles = [
    ["repo:src/prompt.ts", join(REPO_ROOT, "src/prompt.ts")],
    ["repo:extensions/preamble.ts", join(REPO_ROOT, "extensions/preamble.ts")],
    ["repo:templates/assistant/AGENTS.md", join(REPO_ROOT, "templates/assistant/AGENTS.md")],
    ["repo:templates/assistant/SOUL.md", join(REPO_ROOT, "templates/assistant/SOUL.md")],
  ];

  const loaded = new Map();
  for (const [label, path] of repoFiles) {
    const info = measureFile(path, label);
    if (!info) continue;
    loaded.set(label, info);
    inventory.repo.push({ label, bytes: info.bytes, lines: info.lines });
  }

  const tplAgents = loaded.get("repo:templates/assistant/AGENTS.md");
  if (tplAgents) {
    checkForbiddenNames(tplAgents, findings);
    if (tplAgents.bytes > BUDGETS.mainAgentsBytes) {
      findings.push({
        severity: "warn",
        scope: tplAgents.label,
        code: "budget_exceeded",
        message: `${tplAgents.bytes} B exceeds ${BUDGETS.mainAgentsBytes} B budget; trim restatements of tool schemas and launch.ts`,
      });
    }
    if (/\$GOOKO_SHARED_DATA_DIR/.test(tplAgents.text)) {
      findings.push({
        severity: "warn",
        scope: tplAgents.label,
        code: "duplicate_shared_data_hint",
        message: "Repeats $GOOKO_SHARED_DATA_DIR guidance already injected by src/gooko/launch.ts",
      });
    }
  }

  const tplSoul = loaded.get("repo:templates/assistant/SOUL.md");
  if (tplSoul) {
    checkForbiddenNames(tplSoul, findings);
    if (tplSoul.bytes > BUDGETS.mainSoulBytes) {
      findings.push({
        severity: "warn",
        scope: tplSoul.label,
        code: "budget_exceeded",
        message: `${tplSoul.bytes} B exceeds ${BUDGETS.mainSoulBytes} B budget`,
      });
    }
  }

  const promptTs = loaded.get("repo:src/prompt.ts");
  const preambleTs = loaded.get("repo:extensions/preamble.ts");
  if (promptTs && preambleTs && /SHOW_MEDIA_RULE/.test(promptTs.text) && /!\[what it shows\]/.test(preambleTs.text)) {
    findings.push({
      severity: "warn",
      scope: "repo:src/prompt.ts",
      code: "duplicate_media_rule",
      message: "SHOW_MEDIA_RULE duplicates the image/video Markdown rule already injected by extensions/preamble.ts",
    });
  }

  for (const skill of listSkillFiles(join(REPO_ROOT, "skills"))) {
    const info = measureFile(skill.path, `repo:skills/${skill.name}`);
    if (!info) continue;
    inventory.repoSkills.push({ name: skill.name, bytes: info.bytes, lines: info.lines });
    checkForbiddenNames(info, findings);
    if (info.bytes > BUDGETS.skillBytes) {
      findings.push({
        severity: "warn",
        scope: info.label,
        code: "skill_large",
        message: `${info.bytes} B exceeds ${BUDGETS.skillBytes} B soft skill budget`,
      });
    }
  }
}

function auditTranscriptReads(home, userId, assistantIds) {
  const sessionsDir = join(home, "sessions");
  const convIds = [`main_${userId}`, ...assistantIds.map((id) => `assistant_${userId}_${id}`)];
  const stats = {};
  for (const cid of convIds) {
    const dir = join(sessionsDir, cid);
    if (!existsSync(dir)) continue;
    let userTurns = 0;
    const skillReads = {};
    const memoryReads = {};
    for (const file of readdirSync(dir).filter((name) => name.endsWith(".jsonl"))) {
      const lines = readFileSync(join(dir, file), "utf8").split("\n");
      for (const line of lines) {
        if (!line.trim()) continue;
        let obj;
        try {
          obj = JSON.parse(line);
        } catch {
          continue;
        }
        if (obj.type !== "message" || !obj.message) continue;
        if (obj.message.role === "user") userTurns += 1;
        if (obj.message.role === "assistant" && Array.isArray(obj.message.content)) {
          for (const block of obj.message.content) {
            if (block.type !== "toolCall" || block.name !== "read" || typeof block.arguments?.path !== "string") continue;
            const p = block.arguments.path;
            const skillMatch = /([^/]+)\/SKILL\.md$/.exec(p);
            if (skillMatch) {
              skillReads[skillMatch[1]] = (skillReads[skillMatch[1]] || 0) + 1;
            } else if (p.includes("/memory/") || p.startsWith("memory/")) {
              const key = p.replace(/^.*memory\//, "memory/");
              memoryReads[key] = (memoryReads[key] || 0) + 1;
            }
          }
        }
      }
    }
    stats[cid] = { userTurns, skillReads, memoryReads };
  }
  return stats;
}

function auditLiveUser(home, userId, findings, inventory) {
  const userDir = join(home, "users", userId);
  if (!existsSync(userDir)) {
    findings.push({ severity: "error", scope: `live:${userId}`, code: "user_dir_missing", message: `Directory not found: ${userDir}` });
    return;
  }

  const userMd = measureFile(join(userDir, "USER.md"), "live:USER.md");
  if (userMd) {
    inventory.live.push({ label: userMd.label, bytes: userMd.bytes, chars: userMd.chars, lines: userMd.lines });
    checkForbiddenNames(userMd, findings);
    if (userMd.lines > BUDGETS.userMdLines || userMd.chars > BUDGETS.userMdChars) {
      findings.push({
        severity: "warn",
        scope: userMd.label,
        code: "budget_exceeded",
        message: `${userMd.lines} lines / ${userMd.chars} chars exceeds ${BUDGETS.userMdLines} lines / ${BUDGETS.userMdChars} chars budget`,
      });
    }
  }

  const mainAgents = measureFile(join(userDir, "gooko/AGENTS.md"), "live:gooko/AGENTS.md");
  if (mainAgents) {
    inventory.live.push({ label: mainAgents.label, bytes: mainAgents.bytes, lines: mainAgents.lines });
    checkForbiddenNames(mainAgents, findings);
    checkAlwaysOnAntiPatterns(mainAgents, findings);
    if (mainAgents.bytes > BUDGETS.mainAgentsBytes) {
      findings.push({
        severity: "warn",
        scope: mainAgents.label,
        code: "budget_exceeded",
        message: `${mainAgents.bytes} B exceeds ${BUDGETS.mainAgentsBytes} B budget`,
      });
    }
  }

  const mainSoul = measureFile(join(userDir, "gooko/SOUL.md"), "live:gooko/SOUL.md");
  if (mainSoul) {
    inventory.live.push({ label: mainSoul.label, bytes: mainSoul.bytes, lines: mainSoul.lines });
    checkForbiddenNames(mainSoul, findings);
    checkAlwaysOnAntiPatterns(mainSoul, findings);
    if (mainSoul.bytes > BUDGETS.mainSoulBytes) {
      findings.push({
        severity: "warn",
        scope: mainSoul.label,
        code: "budget_exceeded",
        message: `${mainSoul.bytes} B exceeds ${BUDGETS.mainSoulBytes} B budget`,
      });
    }
  }

  const assistantsRoot = join(userDir, "assistants");
  const assistantIds = [];
  if (existsSync(assistantsRoot)) {
    for (const entry of readdirSync(assistantsRoot, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      assistantIds.push(entry.name);
      const aAgents = measureFile(join(assistantsRoot, entry.name, "AGENTS.md"), `live:assistants/${entry.name}/AGENTS.md`);
      if (aAgents) {
        inventory.live.push({ label: aAgents.label, bytes: aAgents.bytes, lines: aAgents.lines });
        checkForbiddenNames(aAgents, findings);
        checkAlwaysOnAntiPatterns(aAgents, findings);
        if (aAgents.bytes > BUDGETS.assistantAgentsBytes) {
          findings.push({
            severity: "warn",
            scope: aAgents.label,
            code: "budget_exceeded",
            message: `${aAgents.bytes} B exceeds ${BUDGETS.assistantAgentsBytes} B budget`,
          });
        }
      }
      const aSoul = measureFile(join(assistantsRoot, entry.name, "SOUL.md"), `live:assistants/${entry.name}/SOUL.md`);
      if (aSoul) {
        inventory.live.push({ label: aSoul.label, bytes: aSoul.bytes, lines: aSoul.lines });
        checkForbiddenNames(aSoul, findings);
        checkAlwaysOnAntiPatterns(aSoul, findings);
        if (aSoul.bytes > BUDGETS.assistantSoulBytes) {
          findings.push({
            severity: "warn",
            scope: aSoul.label,
            code: "budget_exceeded",
            message: `${aSoul.bytes} B exceeds ${BUDGETS.assistantSoulBytes} B budget`,
          });
        }
      }
    }
  }

  const personalSkills = listSkillFiles(join(userDir, "gooko/skills"));
  const sharedSkills = listSkillFiles(join(home, "shared/skills"));
  const allLiveSkills = [...personalSkills.map((s) => ({ ...s, scope: "personal" })), ...sharedSkills.map((s) => ({ ...s, scope: "shared" }))];
  for (const skill of allLiveSkills) {
    inventory.liveSkills.push({ name: skill.name, scope: skill.scope, bytes: skill.bytes, path: relative(home, skill.path) });
  }

  const transcriptStats = auditTranscriptReads(home, userId, assistantIds);
  inventory.transcripts = transcriptStats;
  const totalTurns = Object.values(transcriptStats).reduce((sum, s) => sum + s.userTurns, 0);
  if (totalTurns >= 20) {
    const opened = new Set();
    for (const s of Object.values(transcriptStats)) {
      for (const name of Object.keys(s.skillReads)) opened.add(name);
    }
    const allNames = new Set([...inventory.repoSkills.map((s) => s.name), ...allLiveSkills.map((s) => s.name)]);
    const neverOpened = [...allNames].filter((name) => !opened.has(name)).sort();
    inventory.neverOpenedSkills = neverOpened;
    if (neverOpened.length > 0) {
      findings.push({
        severity: "info",
        scope: `live:${userId}`,
        code: "zero_open_skills",
        message: `${neverOpened.length} skills had 0 reads across ${totalTurns} assistant turns: ${neverOpened.join(", ")}`,
      });
    }
  }
}

const args = parseArgs(process.argv.slice(2));
const findings = [];
const inventory = { repo: [], repoSkills: [], live: [], liveSkills: [], transcripts: {}, neverOpenedSkills: [] };

auditRepo(findings, inventory);
if (args.home) {
  if (!args.userId) {
    console.error("error: --user <userId> is required when --home is set");
    process.exit(2);
  }
  auditLiveUser(args.home, args.userId, findings, inventory);
}

if (args.json) {
  console.log(JSON.stringify({ budgets: BUDGETS, inventory, findings }, null, 2));
} else {
  console.log("=== Repo Assistant Prompts ===");
  for (const item of inventory.repo) console.log(`  ${String(item.bytes).padStart(6)} B  (${item.lines} lines)  ${item.label}`);
  console.log(`  Built-in skills: ${inventory.repoSkills.length} (${inventory.repoSkills.reduce((s, x) => s + x.bytes, 0)} B total)`);

  if (inventory.live.length > 0) {
    console.log("\n=== Live User Assistant Prompts ===");
    for (const item of inventory.live) console.log(`  ${String(item.bytes).padStart(6)} B  (${item.lines} lines)  ${item.label}`);
    console.log(`  Personal + shared skills: ${inventory.liveSkills.length}`);
    for (const [cid, st] of Object.entries(inventory.transcripts)) {
      const openedList = Object.entries(st.skillReads)
        .sort((a, b) => b[1] - a[1])
        .map(([k, v]) => `${k}(${v})`)
        .join(", ");
      console.log(`  Transcript ${cid}: ${st.userTurns} turns | opened skills: ${openedList || "(none)"}`);
    }
  }

  console.log(`\n=== Findings (${findings.length}) ===`);
  if (findings.length === 0) {
    console.log("  ok: no issues found");
  } else {
    for (const f of findings) {
      const tag = f.severity === "error" ? "ERR " : f.severity === "warn" ? "WARN" : "INFO";
      console.log(`  [${tag}] ${f.scope} (${f.code}): ${f.message}`);
    }
  }
}

const hasErrors = findings.some((f) => f.severity === "error");
if (args.strict && hasErrors) process.exit(1);
