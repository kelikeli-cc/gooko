# Several people on one Gooko

> This page describes the system **as it is**, not a plan. The § and D numbers in code comments refer to this page.

One Mac, one set of model subscriptions, one Gooko server, used by a few people (a family, say). Each person has their
own Gooko and a private space that the others cannot see, the owner included. The boundary is privacy in the product,
not isolation by the operating system: every agent runs as the same macOS user and can technically read any file.

## 0. Principles

- **People come first; owner is only a role.** Every person in `users` has a random id; the owner is the one with
  `role = 'owner'`. No owner id is fixed in the code.
- **Every record that belongs to someone says whose it is.** `user_id` is `NOT NULL` in `conversations`, `schedules`,
  `devices` and `pairing_codes`; a project names its person in the `user` field of `project.json`.
- **Each person's things are under their own folder:**

  ```text
  ~/.gooko/
    users/<id>/
      USER.md            about this person
      settings.json      personal settings: their default model, skills turned on or off, MCP scopes, shared servers turned off
      secrets.json       the list of permanent secrets (name, label, when used; no values)
      secrets.vault.json the values of the permanent secrets, each sealed with AES-256-GCM (0600)
      gooko/             this person's Gooko (SOUL.md, AGENTS.md, identity.json, memory/, skills/)
      assistants/<id>/   the assistants this person created (the id is Gooko's: `a` and 8 hex digits, kept when the name changes)
      mcp/mcp.json       their own MCP servers
      data/              data their assistants share
      pi/                Pi agent directory: mcp.json (written by Gooko), mcp-auth.json; auth.json links to ~/.gooko/pi/auth.json
    pi/auth.json         model subscription sign-ins: one for the whole install
    server/bin/secret-get the command MCP servers run to read a secret (rewritten at every server start)
    settings.json        install settings (worktree root, scanned folders, proxy, public addresses, browser and computer switches, keep awake, model list, memory switches, settle check)
    shared/skills/       shared skills
    shared/mcp/mcp.json  shared MCP servers
    projects/<id>/       projects (whose: the `user` in project.json)
    server/              database, TLS, logs, updates
    sessions/ scratch/ <conversation id>/   per conversation
    files/               content-addressed file store (blobs/thumbs/frames; access by ownership in file_refs)
  ```

- **A conversation id names its person.** A person's Gooko is `main_<userId>`; an assistant is
  `assistant_<userId>_<assistant id>` (`src/shared/conversation-ids.ts`). Every conversation id uses only lowercase
  letters, digits, `-` and `_`: the id becomes a folder name and part of `TMPDIR`, and a colon would split a
  `PATH`-like list (a venv, `npm run` and make would all fail). Session and run ids contain no `_`, so the prefix tells
  them apart.
- **Each person starts with only their own Gooko.** No other assistant is made in advance; a person creates a dedicated
  assistant when they want one (by asking Gooko, or in Settings). The server makes the assistant's id (`a` and 8 hex
  digits, the same shape as a person's `u…`); it never changes and has nothing to do with the name or the avatar. A
  rename changes only `name` in `assistant.json`, and the title and form of address the templates wrote into
  `SOUL.md` and `AGENTS.md`; the avatar is only the stored `avatar`. Names are how people and assistants address each
  other (`@name`; `send_to_assistant` takes a name too), so a person's assistants and their Gooko cannot share a name.
- One code path: the owner and members go through the same functions, and only `role` differs. A change to a table
  that already exists is an entry in `src/store-migrations.ts`, which stays for the databases people already have.

### 0.1 Who sees what, who changes what

Gooko is meant for people close to each other, on one Mac, as one macOS user, with agents that have a full shell. On
such a machine, stopping one person from deliberately looking at another's things is neither possible nor needed. What
must hold is that **nothing crosses over**: everything belongs to someone, the code hands out only the person's own by
default, and nobody else's appears or gets mixed in. Three kinds of problem are handled apart:

| Problem | Example | What Gooko does |
|---|---|---|
| **Crossing over** | memory search finds the other person's conversation, a broadcast reaches the wrong person, the other person's skills or MCP servers load at start, a result is delivered to them | A bug, always fixed; `test/isolation.test.ts`, `test/access.test.ts` and others cover the known paths |
| **An agent changing the wrong thing** | it passes the wrong id, or a prompt injection in a web page or document makes it change the other person's things | Another person's project id is answered as "not found", in one place: `gatePersonDialog` (§4.3); the shell and files are not gated |
| **Guarding against a person** | someone deliberately looks at another person's things | Not done. To guard against that, use separate macOS users; the app does not try |

So **what a person sees** follows from the interface and the folders being separate (each person sees only their own,
and an agent looking up someone else's project by id is told it does not exist); **what a person may change** is
gated only for the shared settings. What an agent can do (shell, files, browser, computer, MCP) is not limited per
person by code: other people's things are private, and the prompt says so (`<privacy>` in `launch.ts`). Do not add
read checks or path blocklists at the request or path level: the ownership checks on `GET /v1/fs` and
`GET /v1/files/:id` (§4.3) exist so that image and file links do not cross over, and they go no further.

**Shared identities:** the `gh` sign-in, the git commit identity, ssh keys and the sign-ins of other command line tools
on the host come from the Mac's global configuration and are everyone's: a member's commits, pushes and PRs from Gooko
use the owner's GitHub account. A service that needs separate identities goes through each person's own MCP sign-in or
their own browser.

**Between people there are only messages** (D15 `send_to_member`); there is no shared family space. Things to keep up
together are noted by each person, or passed on as messages.

When two people each make a project on the same repository, they should use worktrees: sessions with worktrees off all
work in the main folder, and two people changing it at once collide (the prompt warns about this; the code does not
stop it). The folder list under "New project" leaves out worktree locations (everyone's sessions are in them; they are
not projects); typing the path by hand still works.

| Kind | What | Owner | Member |
|---|---|---|---|
| **Personal** | conversations, assistants, sessions, routines, projects and worktrees, MCP and sign-ins, secrets, browser, memory and profile, which skills are on, their own skills, default model and thinking level, usage, devices (including pairing a new device of their own) | their own: sees and changes | their own: sees and changes |
| **Shared, read-only** | model list, shared and built-in skills, shared MCP, worktree defaults (branch prefix, location), scanned folders, the browser and computer switches and their scope, keep awake | changes | sees it, controls disabled, labelled "Managed by the host admin, shared by everyone" |
| **Taken in turn** | this computer (Computer use queues), files on the Mac (not other people's personal parts, nor anything in `~/.gooko` outside `shared/`) | uses | uses |
| **Owner's to manage** | members (invite, disable), server self-update, public addresses, the Mac's Reminders, Calendar and Shortcuts (they are in the owner's account there: `src/mac-apps/`) | has the entry points | entry points hidden |

Interface rules: personal things show and edit normally; shared things show to members but are disabled, and skill
cards carry `editable: false`; what the owner manages has its entry points hidden from members ("Members" in the
Settings sidebar, the server's row and "System status" under "Updates & about", "Remote access URLs" on the Computer &
devices page, the per-person view on the usage page).

## 2. Decisions

| # | Decision |
|---|---|
| D1 | Sign-in is by **invitation pairing**: in "Members" the owner adds a person and makes a one-time code (6 digits, a QR code or a link) that expires after 10 minutes; a device paired with it belongs to that person. A member can also pair new devices of their own |
| D2 | The owner cannot see a member's content; the management screen shows only members, device counts, status and usage |
| D4 | A project belongs to the person who made it and is not shared; two people can each make a project on the same repository |
| D5 | Model sign-ins are shared; usage is counted per person; each person has a browser; the computer is taken in turn |
| D12 | Each person's default assistant is called Gooko; they can rename it, change its avatar and write its impression (SOUL.md). Gooko and the assistants share one kind of avatar, `AvatarSpec`: a picture that comes with Gooko (`gooko` only for Gooko itself, `starlight` for any), a drawn avatar, or a picture of the person's choice (cut to a square PNG of at most 512 px, kept in the media store, readable only by that person); an assistant with none shows the first letter of its name. The avatar is changed in Settings, or by the assistant once it has shown the person the look and they agreed (`set_assistant_avatar`) |
| D14 | A member's Gooko first gets to know its person (while their USER.md is empty), then works; the owner of a new install gets the same after first-run setup |
| D15 | `send_to_member`: one person's Gooko passes a message to another person's Gooko, as a note in that person's main conversation; the tool is absent when nobody else uses the host; at most 10 messages per pair of people per hour. The tool's description and result carry the name the other person gave their Gooko, and the note is signed with the sender and their Gooko's name ("A message from alice's Gooko", `src/gooko/dialog-access.ts`); after a rename, the other people's Gooko restart once their current turn ends, to pick up the new name |

## 4. Implementation

### 4.1 People and devices

`src/accounts.ts` (people, devices, pairing codes; only hashes are stored, except of the 6 digits, which are kept until used, replaced or out of date), `src/members.ts` (the owner's members page:
invite, rename, disable, enable). Disabling a person disconnects their devices, stops their running turns and takes no
new work or routines; enabling them again makes their devices work again. CLI: `pair [--user <id>]`, `members`,
`devices`, `revoke <id>`.

### 4.2 Settings

Install settings are in `~/.gooko/settings.json`, changed by the owner; personal settings are in
`users/<id>/settings.json`. `settingsFor(home, userId)` lays the person's own default model and thinking level over the
install settings; when the owner changes the model list and a person's choice is no longer on it, they fall back to the
global default (with the thinking level chosen for it). A Gooko or assistant that follows the defaults changes model
with them (`followDefaults`). One given another model in its conversation keeps it (`keepAssistantModel`), until the
default is chosen there again; its routines without a model of their own follow it.

### 4.3 Access control: one place

- **Requests:** the table of requests (`METHODS` in `src/shared/methods.ts`) says for each who may make it (`self`, or
  `owner` for the admin's) and what every id in its parameters names; a request or an id without that does not
  type-check. `authorize` (`src/access.ts`) checks them before anything runs: a missing id is refused, someone else's
  is answered as "not found", like one that does not exist. An id marked `handler` is looked up among the caller's by
  the request's own code, which `test/access-table.test.ts` goes through one by one.
- **Broadcasts and lists:** conversations, projects, assistants, drafts, online devices and the settings snapshot are
  sent per person; search filters by `user_id` in SQL.
- **Files:** `GET /v1/fs?path=` (files and folder listings) reads, by path, only files and folders in these places:
  `users/`, `shared/`, project folders, and the working folders and worktrees of open conversations (`allowedFsRoots`
  in `src/files/target.ts`). It then takes out what is not the caller's (`pathOwner` in `src/access.ts`): other
  people's personal parts (`users/<other>/`, their conversation folders, their projects `projects/<id>/` and
  worktrees), and the parts of `~/.gooko` outside `shared/` that are the owner's (`~/.gooko/files/` and
  `~/.gooko/server/` are never readable). The check is on the real path (`file://` and `~/` are expanded first,
  relative paths are refused, `O_NOFOLLOW` stops a symlink escape); a folder listing uses `lstat` on its entries and
  follows no symlink. Every stored file (uploads, inline image blocks, images, videos and documents a reply cites,
  avatars) is read through `GET /v1/files/:id` by its ownership in `file_refs`, never by its hash alone; folder rows
  (`file_id IS NULL`) do not count towards a file's owners (`queryFileOwners` in `src/files/store.ts`). Every way in
  that writes (messages, drafts, queued messages, new conversations, avatars) checks ownership through
  `resolveOwnedFiles`.
- **Export:** `GET /v1/export` gives a person everything of their own as one ZIP (`src/export/`), read by their user id
  alone. The owner cannot export a member's.
- **Agents** (`src/gooko/dialog.ts`): lists and actions stay within the person's own (assistants, sessions, routines,
  notes, skills, secrets and MCP are looked up only among theirs); changing shared settings (self-update, shared
  skills) is only for the owner. Another person's project id is answered as "not found", as in the app
  (`gatePersonDialog`: changing and deleting a project, project actions, reading project settings, opening a session
  on it, creating a routine on it; a session that names no project counts as the project it is in): otherwise its
  environment variables, instructions and worktrees would leak into the person's own sessions and routines.
  For a routine that uses secrets, an agent can change its instructions, script and project, but not which secrets it
  may use: only the person grants that, in the app. A project's secret grants work the same way (the checkbox in the
  project settings or on a grant card: a session's card carries its own project, an assistant asks with the `project`
  of `request_secret`). Like conversation grants they are sealed in the server's vault `server/secrets.vault.json`
  (`project-grants:<person id>`), not in `secrets.json` or `project.json`, which an agent can change: a grant forged
  in either file has no effect after a restart. A coding session of that project then uses `run_with_secrets` without
  asking again; assistant conversations and routines do not count. Every use writes a line to the server log, and
  deleting the project clears its grants.

### 4.5 Integrations

- **MCP in two layers** (`src/mcp/layers.ts`): shared, `shared/mcp/mcp.json` (the owner adds and changes servers, with
  the keys set up there; everyone can use them, and each person can turn one off), and personal,
  `users/<id>/mcp/mcp.json`. Each person's Pi reads one file, `users/<id>/pi/mcp.json`, which Gooko writes from "shared
  plus their own"; where names clash, their own wins. Sign-ins (`mcp-auth.json`) are in each person's Pi directory, so
  a shared server that needs OAuth is signed in to once per person; the scope (which conversations may use a server)
  is a personal setting. Scanning the configs of other tools in the host's account (Claude Code, Claude Desktop,
  Cursor, Codex) is only for the owner: those files hold the owner's tokens; a member scans only their projects'
  `.mcp.json`. Keys typed in the form or found on import go into the vault of the person who saves them, and
  `mcp.json` holds only a `secret-get` reference (`src/mcp/credentials.ts`); a client is told that there is a key,
  never the key. For a shared server, everyone's Pi reads from the owner's vault.
  - Whether a shared server is on is each person's setting, on unless they turned it off; its file does not say.
  - The owner can move a server between the two layers. A rename, another URL, a move away from shared or a delete
    signs out the people it concerns, since Pi keeps a sign-in by name and URL (`src/mcp/requests.ts`); saved keys stay
    in the vault, and the delete dialog names them.
- **Skills in four layers:** shared (`shared/skills`, changed by the owner), built-in (the repository's `skills/` and
  those that come with agent-browser; read-only, never copied into a person's folder), personal
  (`users/<id>/gooko/skills`, usable in all of the person's conversations, sessions included) and project
  (`projects/<id>/skills`). Which skills are on is per person: every turn the bridge asks `context` for the skills this
  person turned off, and a conversation already running (of any kind) loses such a skill from its next turn
  (`extensions/skill-precedence.ts`). Of skills with one name, the project's is used in its own project, then the
  personal, the shared and the built-in one (a repository's own comes before them all); a `SKILL.md` Pi cannot load is listed with the reason (`SkillInfo.problem`, `src/skills.ts`).
- **Secrets:** one vault per person (`src/vault/vaults.ts`, `src/vault/`). The install has one random 32-byte master
  key: on a Mac an item in the login Keychain (`gooko.vault` / `master-key-v1`; any other `GOOKO_HOME` has its own
  item `gooko.vault.<path hash>`, so tests and the updater's trial run never touch the real one). It can instead come
  from `GOOKO_VAULT_KEY` (the environment or `server/gooko.env`) or a 0600 key file (`GOOKO_VAULT_KEY_FILE`,
  `server/vault.key`; when not on a Mac it is made on the first save, and backing it up is up to you). Each person's
  key is derived with HKDF-SHA256(master key, person id); each value is sealed on its own, with the AAD bound to the
  person and the name, so a value renamed or copied into someone else's file does not open. Every file records the id
  of its master key, so a wrong master key (`GOOKO_VAULT_KEY` changed, or the terminal and the service reading
  different places) is an error rather than values sealed under two keys. The master key is made only on the first
  save; when sealed values exist but the master key cannot be read (Keychain locked, item deleted, another machine) it
  is an error, and a new key is never made. At start the server takes `GOOKO_VAULT_KEY` out of its own environment, so
  Pi and the commands agents run do not inherit it. MCP servers read values with
  `server/bin/secret-get --user <id> --name <NAME>`, and `mcp.json` holds no plain text; the script sets
  `GOOKO_HOME` itself and clears `NODE_OPTIONS` and other variables a project may bring in. A master key that is only
  in the server's environment is out of `secret-get`'s reach: put it in `server/gooko.env` or use a key file.
  - Operations: `node src/cli.ts vault status` (where the master key is, whether it is right, how many values each
    person has sealed); `vault rotate-key` (seals everything with a new Keychain master key; the old one is kept for a
    person to delete; a rotation that stopped halfway finishes with the same key when run again) needs the server
    stopped and must run in the Mac's desktop session (Terminal): an SSH session cannot read values in the login
    Keychain, and over SSH the error points to System status in Settings → Updates & about, where the server's
    result shows.
- **Browser:** each person has an isolated Chrome managed by cua-driver (`src/browser-control.ts`), with a profile
  named after the person's id (`~/Library/Application Support/CuaDriver/BrowserProfiles/<id>`), one driver session per
  person (`browser:<id>`) and one lease. It works in the background, closes after five idle minutes and keeps its
  sign-ins.
- **Computer:** one, taken in turn (`src/computer-control.ts`). Each conversation has its own cua-driver session (the
  cursor is labelled "who · which conversation"), and leases queue (at most 90 seconds, and no wait once the turn has
  ended). While someone is using the keyboard or mouse, foreground actions wait at most 20 seconds. Other people's
  browsers are hidden before an action, and their windows are never touched; browser tools go only through the
  browser path. `run_script` runs inside the driver, so Gooko first reads the script text for what a direct call would
  be refused: blocked key chords, other people's browser windows and secure fields (`inspectRunScript`,
  `src/computer-batch.ts`). The lock, log-out, sleep and shut-down key chords and the tools that
  change the driver's settings are refused by the driver's own policy as well, also when a script builds them: at
  start the server hands the cua-driver daemon to launchd (`com.trycua.cua-driver`) with
  `~/.gooko/server/cua-driver-policy.rego` in its environment (`src/cua-daemon.ts`; only for the default Gooko folder
  and outside smoke tests, and left alone when the policy has not changed). After upgrading cua-driver, run
  `node spikes/cua-policy.ts` on the host.

### 4.6 Usage and running at once

Usage is recorded per conversation and counted per person (`store.usageToday/usageRecent(userId)`), only to look at:
under "Usage" in Settings a member sees their own, the owner sees the total and each person's today. There is no
daily limit, and nothing is stopped for using a lot.

The sessions running at once are counted per person (`GOOKO_MAX_RUNNING_SESSIONS`, default 3 per person); another
person's sessions take none of one's own places. A message over the limit is not refused: the conversation shows it
as waiting, and it starts in order of arrival when one of the person's own sessions finishes; while it waits it holds
no Pi process. Stopping, archiving, restarting (including the pause before an update) or the person being disabled
counts as an interruption, and the text is kept.
