# Security

## What Gooko trusts

Gooko runs AI agents on your Mac, or the Linux server you install it on ([docs/server.md](docs/server.md)), with **full access**, the same as running Pi or another coding agent in a terminal:

- **No sandbox, no approvals.** A conversation can read and write any file your user can, run any command, reach the
  network and use the logins on that Mac (Git, GitHub CLI, cloud tools, the Keychain items your user can read).
  The base prompt asks the agent to check with you before risky actions (force pushes, deleting remote branches,
  merging pull requests, commenting on other people's work, changing Gooko's own settings), but that is a request to
  the model, not a control.
- **Repositories are read as text.** A session loads a repository's `AGENTS.md`, skills and prompt templates, but never
  its Pi extensions, settings, MCP configuration or system prompt. A repository can still ask the agent to do things
  in plain words: treat repositories you do not trust as you would in a terminal.
- **Conversations, memory and sign-ins are kept on that Mac.** What a request needs (your message, the files and command
  output the agent reads for it) is sent to the model provider you chose.
- **Computer and browser control** are on for your own conversation and coding sessions by default, but do nothing
  until you grant macOS the permissions they need (Accessibility, Screen Recording). Turn them off or narrow them in
  Settings → Browser & computer use.
- **Reminders, Calendar and Shortcuts** of the host Mac are off by default. The owner turns each on in Settings → Integrations, and
  macOS asks for its permission. While one is on, the server deletes an item, or changes an event with invitees, only
  after the owner says yes on a card; it cannot tell whether a list or calendar is shared, so a change to one shows to
  the people it is shared with. A shortcut may do anything the owner built it to do, and Gooko cannot see what, so each
  run waits for a yes; one the owner lets always run then runs at once with whatever the agent gives it, also in
  scheduled tasks allowed to use Shortcuts, until they take that back in Settings. Like the rest above, this is about Gooko's own tools: the agent also has a shell.

- **Other computers** are reached only when you let them. Your own is let in by a switch in the Gooko app on that
  computer (Settings → Computer & devices, off by default); the server and its agents cannot turn it on. While it is on
  and the app is open, your assistants run commands and change files there as you, over its network, with no approval,
  like on the host: whoever controls the host then controls that computer too. Turning it off, or removing the device,
  ends the connection and what runs there. The owner can also add servers Gooko signs in to with SSH, using the SSH setup of the
  host's account. Gooko keeps no password or key for them, and shows a server's key fingerprint before it is trusted the first
  time or after it changed.

Run Gooko on a Mac and a user account whose contents you are willing to let an agent act on.

## Connections

- Clients reach the host over your LAN or a private network you set up (Tailscale, WireGuard and the like). Gooko does
  not open anything to the internet by itself; don't forward its port publicly.
- A new install listens on the host Mac alone (`127.0.0.1`, port 4801): nothing else on the network can reach it.
  When you make a pairing code for another device (or invite a member), it starts listening on every network
  interface (the host setting `listenOnNetwork`), so the other devices on that network can reach it; each still needs
  a pairing to get in. Settings → Computer & devices → Allow other devices to connect turns it off again. An install from before this setting keeps
  listening on every interface until you turn it off. `GOOKO_BIND` in `~/.gooko/server/gooko.env` overrides the
  setting (`127.0.0.1` keeps it to the host whatever you pair); to choose the port, `GOOKO_PORT`.
- A server on a Linux machine of its own never listens on every interface by itself, since the machine may be on the
  public internet: [docs/server.md](docs/server.md#who-can-reach-it) says how devices reach it.
- The connection is TLS with a self-signed certificate. A client learns the certificate's SHA-256 fingerprint from the
  pairing link (or QR code) and accepts only that certificate. Treat a pairing link like a password: anyone who has an
  unused one can pair a device.
- The 6-digit pairing code replaces the link for a person who types it. It is too short to carry the fingerprint, so
  both sides run a password-authenticated key exchange over the digits and the certificate (CPace,
  `src/pairing-code.ts`): someone in between with another certificate fails, learns nothing to test guesses against, and
  the client accepts a certificate only after the server proved the code. A code works once and for 10 minutes, and 5
  tries end it, from however many addresses; the most a stranger gets at a code is 5 guesses at 6 digits, 1 in 200,000.
  Up to 3 codes, each for another person, can be open at a time (a fourth ends the digits of the oldest, not its link).
  Nothing sent says which of them is meant, so every try counts for all of them, and is a guess at each: with 3 open, 5
  tries hit one of them 3 times in 200,000. Someone who can reach the server can use the tries up, so that you need a
  new code or the QR code; they get nothing else. Someone who poses as the server gets 3 guesses at the device each time
  a person types a code to them, 3 in a million: an app looks at no more answers than there can be codes. The apps never
  try again by themselves. Making a new code ends the one before it, link and QR code included. The key exchange is our
  own code around the X25519 of OpenSSL and CryptoKit, checked against the draft's test vectors; its map to the curve
  does not run in constant time, as the draft asks, which five tries over a network cannot make use of.
- While a pairing code can be used, a Mac that listens on every interface announces its name and address on the local
  network (Bonjour, `_gooko._tcp`), so that the other device finds it. It stops when the code is used or runs out. Nothing
  announced is trusted.
- Every client call needs a device token, including from the host itself. Revoke lost devices in
  Settings → Computer & devices.

## Updates

The desktop app updates itself from the public releases on GitHub, over https only. It checks the download's size and
SHA-256 against the release, and installs it only when the app inside is signed by the same developer as the app that
is running. The server inside the app is replaced the same way
(`docs/update.md`). A server on its own updates from the same releases, over https only, and holds the package to the size
and SHA-256 its release names; the package is not signed.

## Several people on one host

People sharing a host each see only their own conversations, assistants, memory and settings in the apps. This is
privacy in the product, **not isolation in the operating system**: all agents run as the same macOS user and can read
each other's files. A computer you let your assistants use is offered to yours alone, but the same holds for it: the
connection to it ends in a server that runs as that user. Share a host only with people you trust with that user's data. See `docs/multi-user.md`.

## Secrets

Secrets you save in Gooko are sealed in an encrypted file under a master key kept in the macOS Keychain (on Linux in a
file only your user can read, or given to the server in its environment), and handed to one command at a time; they are kept out of messages, the database and
session files, and command output is scrubbed of them. Model logins live in Pi's `~/.gooko/pi/auth.json` and each
person's MCP logins in `~/.gooko/users/<id>/pi/mcp-auth.json`, readable by your user. An agent with full access can
read all of these: the protections keep secrets out of transcripts, not away from the agent.

## Supported versions

Only the latest release and `main` get security fixes. Check that a problem is still there in the latest release before
you report it, if you can.

## Reporting a vulnerability

Please report security problems privately through GitHub's **Report a vulnerability** (the repository's Security
tab), not in a public issue. Include what you found, how to reproduce it and the version you run. You will
get an answer within a week.
