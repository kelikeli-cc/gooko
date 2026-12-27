# The apps' requests

How the apps ask the server for something: names, params, answers and errors. Read this before adding or changing a
request. The other frames (`snapshot`, `entry_updated`, `command`, pairing …) are described in `src/protocol.ts`, and what
holds for all of them in `docs/guardrails/protocol-and-projection.md`. The agents' own tools
(`src/shared/bridge-methods.ts`) are another interface with its own names: some look alike, and a change here never
renames one there.

## One request

An app sends `{ t: "request", key, method, params }` and gets `{ t: "response", key, result }` or
`{ t: "response", key, error }`. One method is:

| Where | What |
|---|---|
| `src/shared/methods.ts` | Its row: who answers (`area`), who may ask (`access`), what each ID in the params names (`ids`), whether it is answered while the server waits to restart (`whileRestarting`) |
| `src/shared/rpc-contracts.ts` | The types of its params and result; an answer's own type is in `src/shared/rpc-results.ts` or `src/protocol.ts` |
| Its area (`src/gooko/requests.ts` lists them; `src/server.ts` for `connection`) | The answer, a function in a map by method |
| `apps/ios/Gooko/Network/RpcMethod.swift` | Its case, when the iPhone app calls it |
| `test/fixtures/protocol-samples.json` | A sample of the answer, when the iPhone app reads it |

The compiler asks for each of these but the last two: a method without a row, a row without a type, an ID without a kind
and a method without an answer do not compile, nor does a call with a param the contract does not have. The desktop app sends with `client.request`, elsewhere with
`requestFrame`, never a frame built by hand.

Types say nothing about what arrives. A handler reads its params with the helpers it is given (`text`, `need` …), which
refuse a wrong field with `invalid_params`.

## Names

- `<domain>.<verb>` or `<domain>.<resource>.<verb>`: lower case, `camelCase` inside a part, the verb last.
- Reading: `list` a collection, `get` one thing or a state; `search`, `check`, `probe`, `preview`, `test` … for what they
  say. `readsOnly` (`src/shared/methods.ts`) has them all and goes by them, and with it whether an app offers "Try again" after no answer came: a request that
  changes something never starts its last part with one of them.
- Writing: `create`, `save` (new or changed, whole), `update` (only the fields given), `delete` (gone), `remove` (taken
  off a list, the thing stays), `set<Field>`, `start` / `stop` / `cancel`. On and off is one method, `setEnabled`.
- Never a second method in a param: no `op`, no `action`. Access and the refusal while restarting are per method. A
  param may choose how (`sessions.pr.merge` with `method: "squash"`), not what.

## Params and results

- `camelCase`. The thing the domain is about is `id`; anything else is `<kind>Id` (`conversationId`, `projectId`). In
  `conversations.*` and `sessions.*`, `id` is the conversation. Integrations go by `name`.
- A result is an object, never a bare list: `{ skills: [...] }`.
- A moment is `…At` in milliseconds; a length has its unit (`timeoutMinutes`, `durationMs`).
- A write answers with the new state when nothing pushes it (settings, devices, members, secrets, automation), and
  with `{}` or the new `id` when a frame does (conversations, tasks, projects).

## IDs and access

`authorize` (`src/access.ts`) checks a request before it is answered, by its row. A needed ID that is missing is
`invalid_params`. Someone else's is answered like one that does not exist, so nobody can find out what others have. An
ID the row gives as `"handler"` is looked up by the handler among the caller's own, and has a case in
`test/access-table.test.ts`. `null` and `""` count as left out.

## Errors

`error: { code, message }`, over the socket and over `/v1/*` (there as `{ error: { code, message } }` with the status).
The codes are in `src/shared/error-codes.ts`, the statuses in `src/http-answer.ts`.

| Code | HTTP | When | "Try again" |
|---|---|---|---|
| `invalid_params` | 400 | A field is missing or wrong; an unknown method | |
| `unauthorized` | 401 | The device's token is not valid (HTTP; a socket is closed instead) | |
| `forbidden` | 403 | Only the admin may | |
| `not_found` | 404 | Not there, or someone else's | |
| `conflict` | 409 | Not in this state: the name is taken, the task is not ready, the app is of another version | |
| `too_large` | 413 | A file over the limit | |
| `rate_limited` | 429 | Too many at once | yes |
| `restarting` | 503 | The server is about to restart and takes nothing new | yes |
| `not_configured` | 409 | Something has to be set up first: no account, no driver, not a Mac | |
| `unavailable` | 503 | Something it depends on does not answer now | yes |
| `timeout` | 504 | It took too long | reads only |
| `failed` | 500 | Everything else; the message says what | |

- The message is for a person, in their language, and says what to do (`clientError(en, zh, code?)` in
  `src/client-errors.ts`). An app shows it and never searches it; what it does goes by the code.
- An error without a code is `failed`. Give a code where an app or a person acts on it. A stack stays on the server.
- A change that got no answer may have happened: the app says to check, and does not offer it again.
- What an app finds itself has the same shape: no answer in time is `timeout`, no connection is `unavailable`.

## Another version

The apps and the server talk only when `PROTOCOL_VERSION` is the same on both. Two sets of methods are the exception:
`server.update.*` and `devices.revoke` keep their names, params and results in every version from 20 on, so that an app
can update a server that is behind, or leave it (I8 of `docs/guardrails/protocol-and-projection.md`).

## What checks what

| Check | Holds |
|---|---|
| `tsc` | The table, the contract and the handlers have the same methods; every ID has a kind |
| Biome (`scripts/biome/request-frame.grit`) | No request frame built by hand |
| `scripts/guard.mjs` | The form of a name, no `op` or `action`, the iPhone app's names, one protocol number |
| `test/access-table.test.ts` | Every ID and every admin's method, from someone who may not |
| `REVIEW.md` | The right domain and verb, the right code, a message that helps |
