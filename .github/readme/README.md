# The README's pictures

`logo.png` is the app icon with round corners. The screenshots show made-up data, never a real account: they come from
`pnpm demo`, and the same six are taken once per language, into `en/` (for `README.md`) and `zh-CN/` (for
`README.zh-CN.md`).

```bash
pnpm demo --ios                # English
pnpm demo --lang zh-CN --ios   # Chinese; without --ios, the desktop app alone
pnpm demo:clean                # when done: deletes the demo's data and its simulator
```

Choose **Get started** in the window that opens. The story starts over with each `pnpm demo`, times included, so take
the pictures soon after, in this order: opening a conversation clears its unread mark.

| File | Page | State | Theme |
|---|---|---|---|
| `chat-light.png` | Desktop, Gooko's conversation | As it opens, scrolled to the end: the fixed bug, the partner's message and the last reply in view | Light |
| `chat-dark.png` | The same | The same, nothing moved | Dark |
| `tasks.png` | Desktop, For you | The first tab, pointer outside the window | Light |
| `session.png` | Desktop, Fix Safari export | The sidebar on the right open on **Branch**: PR #128 and its passed checks | Light |
| `ios-chat.png` | iPhone, Gooko's conversation | Scrolled to the end, keyboard down | Light |
| `ios-tasks.png` | iPhone, the task list | The first tab | Light |

- **Desktop:** the window opens at 1280 × 800; leave it so. On a Retina display (2x) the file is 2560 × 1600. Settings →
  General → Theme changes the theme. `screencapture -ow .github/readme/en/chat-light.png`, then click the window: it is taken
  without its shadow.
- **iPhone:** `xcrun simctl io "Gooko Demo" screenshot --mask=alpha .github/readme/en/ios-chat.png`. The demo sets the clock
  to 9:41 and the battery to full. The file is 1206 × 2622.

Each place in the two READMEs is an HTML comment until its picture is there, so that none shows broken: delete its first
line (`<!-- Waiting for its picture …`) and its last (`-->`).
