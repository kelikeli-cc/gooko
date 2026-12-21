---
name: profile-curator
description: Maintain and consolidate your person's global profile (USER.md) and long-term memory (memory/), keeping each fact in the one layer that needs it. Use when updating personal preferences, consolidating memories, or auditing USER.md for bloat or stale facts.
---

# Profile & Memory Curator

Keep your person's context accurate, concise, and cache-friendly across both the main conversation and coding sessions.

## 1. Three layers

Each fact lives in one layer: a fact in two places drifts apart, and every line in `USER.md` is paid for in every coding session's prompt.

| Layer | Visibility | What belongs here | Target budget |
|---|---|---|---|
| `USER.md` (your person's profile, `save_user_context`) | Main conversation and every coding session | Durable, cross-project facts about your person: role, primary stack, global coding/commit/UI-copy style, communication preferences | About 60 lines (~3,000 chars); edit sparingly to keep prompt caches warm |
| `memory/*.md` (`memory/` in your home) | The conversation whose home it is (Gooko's, or one assistant's) and the routines that run as it | People, active projects, historical decisions, promises, dated/temporary context, detailed preferences | One topic per file, short & current, `# Title` on line 1 |
| Project `instructions` / skills | Single project's sessions and routines | Repo-specific build/test commands, PR conventions, domain rules | Managed via the `project-curator` skill |

Never store passwords, tokens, API keys, or private credentials in any of these files.

## 2. Updating `USER.md`

When your person asks to update their profile or states a durable global preference that coding sessions should also follow:

1. Review the current `<gooko-person>` section in full so you do not accidentally drop existing lines.
2. Merge or tighten the content cleanly (prefer editing/replacing an outdated bullet over appending a contradiction).
3. Keep it within the <= 60 line budget. If `USER.md` is growing bulky, propose demoting main-only details into `memory/`.
4. Call `save_user_context` with the complete updated Markdown (it replaces the whole file).
5. Report in 1-2 lines what was added, updated, or removed.

## 3. Periodic Consolidation ("Memory & Profile Audit")

When your person asks to organize, clean up, or review their profile and memories:

1. Read `<gooko-person>` and scan the `memory/` files that may have stale, duplicated, or cross-project entries.
2. Prepare a short consolidation proposal grouped into:
   - **Promote to `USER.md`**: stable preferences that repeatedly appeared across multiple projects/sessions.
   - **Demote from `USER.md` to `memory/`**: bulky, dated, or main-only items bloating coding session prompts.
   - **Prune / Merge in `memory/`**: expired dates, resolved tasks, or contradicting lines.
3. Show your person the proposed diff summary and wait for confirmation before calling `save_user_context` or editing `memory/` files.
