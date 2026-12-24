// Electron side of the scroll lab (scroll-lab.mjs): opens each scenario in a fresh hidden window, serves its requests
// (a real wheel gesture over CDP, a resize, a screenshot), and prints one JSON line per scenario.
const { app, BrowserWindow } = require("electron");
const fs = require("node:fs");
const path = require("node:path");

const [dist, list, shots] = [process.env.LAB_DIST, process.env.LAB_SCENARIOS, process.env.LAB_SHOTS];
const SCENARIO_MS = 120_000;

async function run(name) {
  const win = new BrowserWindow({
    show: process.platform === "linux",
    width: 1180,
    height: 820,
    useContentSize: true,
    paintWhenInitiallyHidden: true,
    webPreferences: { backgroundThrottling: false },
  });
  try {
    win.loadFile(path.join(dist, "scroll-lab.html"), { query: { sc: name } });
    const started = Date.now();
    for (;;) {
      await new Promise((r) => setTimeout(r, 50));
      let st;
      try {
        st = JSON.parse(
          await win.webContents.executeJavaScript("JSON.stringify({ r: window.LAB_RESULT, e: window.LAB_ERROR, q: window.LAB_REQ, a: window.LAB_ACK || 0 })"),
        );
      } catch {
        continue;
      }
      if (st.q) {
        if (st.q.snap && shots) fs.writeFileSync(path.join(shots, `${name}-${st.q.snap}.png`), (await win.webContents.capturePage()).toPNG());
        if (st.q.resize) win.setContentSize(st.q.resize[0], st.q.resize[1]);
        if (st.q.scroll) {
          if (!win.webContents.debugger.isAttached()) win.webContents.debugger.attach("1.3");
          const [w, h] = win.getContentSize();
          await win.webContents.debugger.sendCommand("Input.synthesizeScrollGesture", {
            x: Math.round(w / 2),
            y: Math.round(h / 2),
            yDistance: -st.q.scroll,
            gestureSourceType: "mouse",
            speed: st.q.speed,
            preventFling: true,
          });
        }
        await win.webContents.executeJavaScript(`window.LAB_REQ = null; window.LAB_ACK = ${st.a + 1};`);
      }
      if (st.r) return st.r;
      if (st.e) return { name, error: st.e };
      if (Date.now() - started > SCENARIO_MS) return { name, error: "timed out" };
    }
  } finally {
    win.destroy();
  }
}

// Each scenario closes its window before the next opens: that is not the end of the run.
app.on("window-all-closed", () => {});
app.whenReady().then(async () => {
  try {
    let names = list ? list.split(",") : [];
    if (names.length === 0) names = (await run("__list")).info;
    for (const name of names) {
      const result = await run(name).catch((error) => ({ name, error: String(error?.stack ?? error) }));
      process.stdout.write(`${JSON.stringify(result)}\n`);
    }
    app.exit(0);
  } catch (error) {
    process.stderr.write(`${error?.stack ?? error}\n`);
    app.exit(1);
  }
});
