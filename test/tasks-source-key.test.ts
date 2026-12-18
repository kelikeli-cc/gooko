// One key for one thing (src/tasks/source-key.ts): however a routine writes a pull request, a message, a ticket or a
// mail down, a suggestion and a task about it meet on the same key.
import assert from "node:assert/strict";
import { test } from "node:test";
import { sourceOf } from "../src/tasks/source-key.ts";

const key = (input: Parameters<typeof sourceOf>[0]) => sourceOf(input).key;
const same = (expected: string, ...inputs: Parameters<typeof sourceOf>[0][]) => {
  for (const input of inputs) assert.equal(key(input), expected, JSON.stringify(input));
};

test("a pull request or an issue: one key from its link, its id, and either case", () => {
  same(
    "github:acme/app#12",
    "https://github.com/acme/app/pull/12",
    "https://github.com/Acme/App/pull/12/files?diff=split#discussion_r1",
    "https://github.com/acme/app/issues/12",
    { app: "github", id: "acme/app#12" },
    { app: "GitHub", id: "Acme/App#12" },
    { app: "gh", id: "acme/app/pull/12" },
    { link: "https://www.github.com/acme/app/pull/12/" },
  );
  assert.notEqual(key("https://github.com/acme/app/pull/13"), "github:acme/app#12");
  // A page of the repository that is no pull request or issue is just that page.
  assert.equal(key("https://github.com/acme/app/actions/runs/9"), "link:github.com/acme/app/actions/runs/9");
});

test("a chat message: its channel and time; a reply counts under its thread's first message", () => {
  same(
    "slack:C0AB12CD:1765432100.123456",
    "https://acme.slack.com/archives/C0AB12CD/p1765432100123456",
    { app: "slack", id: "C0AB12CD/1765432100.123456" },
    { app: "Slack", id: "c0ab12cd:p1765432100123456" },
    // Replies in that thread, by link and by id.
    "https://acme.slack.com/archives/C0AB12CD/p1765439999000100?thread_ts=1765432100.123456&cid=C0AB12CD",
    { app: "slack", id: "C0AB12CD/1765439999.000100", thread: "1765432100.123456" },
    // The thread given the way an id is, with its channel.
    { app: "slack", id: "C0AB12CD/1765439999.000100", thread: "C0AB12CD/1765432100.123456" },
  );
  assert.equal(key("https://acme.slack.com/archives/C0AB12CD/p1765439999000100"), "slack:C0AB12CD:1765439999.000100");
  // A reply's own link does not always say its thread: said beside it, the thread still is the thing.
  assert.equal(key({ link: "https://acme.slack.com/archives/C0AB12CD/p1765439999000100", thread: "1765432100.123456" }), "slack:C0AB12CD:1765432100.123456");
});

test("a ticket by its key in capitals; a mail by its conversation; a document by its id", () => {
  // A board's link names the ticket in its query, among other things.
  assert.equal(key("https://acme.atlassian.net/jira/software/projects/OPS/boards/3?selectedIssue=OPS-481&view=detail"), "jira:OPS-481");
  same("jira:OPS-481", "https://acme.atlassian.net/browse/ops-481", "https://acme.atlassian.net/browse/OPS-481?focusedCommentId=7", {
    app: "jira",
    id: "ops-481",
  });
  same("linear:ENG-77", "https://linear.app/acme/issue/ENG-77/fix-the-login-loop", { app: "linear", id: "eng-77" });
  same(
    "mail:18c2f0a9b7d4e611",
    "https://mail.google.com/mail/u/0/#inbox/18c2f0a9b7d4e611",
    { app: "gmail", id: "18c2f0a9b7d4e611" },
    // A message of that conversation, said with its thread.
    { app: "mail", id: "18c2f0a9b7d4ffff", thread: "18c2f0a9b7d4e611" },
    // The fragment may carry a query of its own.
    "https://mail.google.com/mail/u/0/#inbox/18c2f0a9b7d4e611?projector=1",
  );
  // A mailbox with no conversation in the link is no one thing: no key, rather than one every mail would share.
  assert.equal(key("https://mail.google.com/mail/u/0/#inbox"), undefined);
  assert.equal(key("https://docs.google.com/document/d/1AbCdEfGhIjKlMnOpQrSt/edit#heading=h.1"), "gdoc:1AbCdEfGhIjKlMnOpQrSt");
  assert.equal(key({ app: "calendar", id: "evt_9f2" }), "calendar:evt_9f2");
});

test("any other link is its page: its query kept in one order, without what only says how one got there; what cannot be read has no key", () => {
  same("link:status.example.com/incidents/42", "https://status.example.com/incidents/42?utm_source=mail&utm=x#top", "https://STATUS.example.com/incidents/42/");
  // What tells two pages of one address apart stays: two calendar events, two wiki pages are two things.
  same(
    "link:calendar.example.com/calendar/event?eid=abc&view=day",
    "https://calendar.example.com/calendar/event?view=day&eid=abc",
    "https://calendar.example.com/calendar/event?eid=abc&view=day&fbclid=1",
  );
  assert.notEqual(key("https://calendar.example.com/calendar/event?eid=abc"), key("https://calendar.example.com/calendar/event?eid=xyz"));
  assert.notEqual(key("https://wiki.example.com/viewpage.action?pageId=1"), key("https://wiki.example.com/viewpage.action?pageId=2"));
  // Two services on one machine are two places; an id in a path keeps its case.
  assert.deepEqual(
    [key("http://host.local:3000/items/Ab1"), key("http://host.local:8080/items/Ab1")],
    ["link:host.local:3000/items/Ab1", "link:host.local:8080/items/Ab1"],
  );
  // A link written where the id goes is still the link.
  same("github:acme/app#12", { app: "github", id: "https://github.com/acme/app/pull/12" }, { id: "https://github.com/acme/app/pull/12" });
  assert.equal(key({ app: "slack", id: "https://acme.slack.com/archives/C0AB12CD/p1765432100123456" }), "slack:C0AB12CD:1765432100.123456");
  // An app's name is a word a model wrote, any word: none of them is special.
  assert.deepEqual(sourceOf({ app: "constructor", id: "12" }), { key: "constructor:12", app: "constructor" });
  assert.deepEqual(sourceOf({ app: "__proto__", id: "12" }), { key: "__proto__:12", app: "__proto__" });
  assert.equal(key("https://example.com"), "link:example.com/");
  for (const nothing of [undefined, "", "not a link", "ftp://example.com/x", { app: "slack" }, { id: "12" }, {}])
    assert.equal(key(nothing as never), undefined, JSON.stringify(nothing));
  // A link of a known app comes before an id written beside it (seen with a real model: the channel's name for its id).
  assert.equal(
    key({ app: "slack", id: "#finance p1765432100123456", link: "https://acme.slack.com/archives/C0AB12CD/p1765432100123456" }),
    "slack:C0AB12CD:1765432100.123456",
  );
  // Beside a link that is only a page, the app and id say what it is; the link is kept for the person to open.
  assert.deepEqual(sourceOf({ app: "jira", id: "OPS-1", link: "https://acme.example.com/tickets/1?x=1" }), {
    key: "jira:OPS-1",
    app: "jira",
    link: "https://acme.example.com/tickets/1?x=1",
  });
  assert.deepEqual(sourceOf({ app: "notion", id: " page 12 " }), { key: "notion:page12", app: "notion" });
});
