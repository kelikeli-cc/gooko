import * as stylex from "@stylexjs/stylex";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "streamdown/styles.css";
import "./index.css";
import { App } from "./App.tsx";
import { loadSystemClock } from "./clock.ts";
import { RendererErrorBoundary } from "./components/RendererErrorBoundary.ts";
import { Button } from "./components/ui/Button.tsx";
import { reportError, watchUncaughtErrors } from "./errorReports.ts";
import { t } from "./i18n.ts";
import { colors } from "./theme/tokens.stylex.ts";

function RendererErrorFallback() {
  return (
    <main {...stylex.props(styles.fallback)}>
      <h1 {...stylex.props(styles.title)}>{t("recovery.renderFailed")}</h1>
      <Button onClick={() => window.location.reload()}>{t("recovery.reload")}</Button>
    </main>
  );
}

const styles = stylex.create({
  fallback: {
    minHeight: "100vh",
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    gap: 12,
    color: colors.ink,
  },
  title: { margin: 0, fontSize: 16, fontWeight: 600 },
});

watchUncaughtErrors();

// This Mac's clock settings before the first frame, so no time is drawn twice; again whenever the window comes forward.
window.addEventListener("focus", () => void loadSystemClock());
void loadSystemClock().finally(() =>
  createRoot(document.getElementById("root")!, {
    onCaughtError(error, { componentStack }) {
      console.error(error);
      reportError("render", error, componentStack);
    },
  }).render(
    <StrictMode>
      <RendererErrorBoundary fallback={<RendererErrorFallback />}>
        <App />
      </RendererErrorBoundary>
    </StrictMode>,
  ),
);
