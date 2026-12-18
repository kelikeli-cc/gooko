// Shared provider marks for Settings and the model picker: each provider's one-color logo (assets/providers, from
// models.dev), drawn in the text color; a provider without one gets the processor icon.

import * as stylex from "@stylexjs/stylex";
import type { CSSProperties, ReactNode } from "react";
import { IconProcessor } from "@/icons/central";
import { Icon } from "../icon.tsx";

const FILES = import.meta.glob<string>("../assets/providers/*.svg", { eager: true, query: "?raw", import: "default" });
// A data address, not the file's: the page is a file:// one, where a mask from another file is refused.
const LOGOS = new Map(
  Object.entries(FILES).map(([path, svg]) => [path.slice(path.lastIndexOf("/") + 1, -4), `url("data:image/svg+xml,${encodeURIComponent(svg)}")`]),
);

/** The logo for a Pi provider id: its own, else its first part's (`openai-codex` → `openai`, `minimax-cn` → `minimax`). */
function logoFor(provider: string): string | undefined {
  const parts = provider.toLowerCase().split("-");
  for (let n = parts.length; n > 0; n--) {
    const logo = LOGOS.get(parts.slice(0, n).join("-"));
    if (logo) return logo;
  }
  return undefined;
}

export function ProviderMark({ provider, size = 15, className, style }: { provider: string; size?: number; className?: string; style?: CSSProperties }) {
  const logo = logoFor(provider);
  if (!logo) return <Icon icon={IconProcessor} size={size} className={className} />;
  const own = stylex.props(styles.logo);
  return (
    <span
      aria-hidden="true"
      className={className ? `${own.className ?? ""} ${className}` : own.className}
      style={{ ...(className ? {} : { width: size, height: size }), ...own.style, ...style, maskImage: logo }}
    />
  );
}

export const providerIcon = (provider: string): ReactNode => <ProviderMark provider={provider} />;

const PROVIDER_NAMES: Record<string, string> = {
  anthropic: "Anthropic",
  openai: "OpenAI",
  "openai-codex": "OpenAI Codex",
  google: "Google",
  "google-ai-ultra": "Google AI Ultra",
  "google-gemini-cli": "Google Gemini",
  mistral: "Mistral",
  xai: "xAI",
  deepseek: "DeepSeek",
  groq: "Groq",
  openrouter: "OpenRouter",
  "amazon-bedrock": "Amazon Bedrock",
  "github-copilot": "GitHub Copilot",
  "google-vertex": "Google Vertex AI",
  huggingface: "Hugging Face",
  "kimi-coding": "Kimi For Coding",
  minimax: "MiniMax",
  moonshotai: "Moonshot AI",
  nvidia: "NVIDIA",
  opencode: "OpenCode Zen",
  "opencode-go": "OpenCode Go",
  "vercel-ai-gateway": "Vercel AI Gateway",
  zai: "Z.AI",
};

export const providerLabel = (id: string) => PROVIDER_NAMES[id] ?? id.replace(/[-_]/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());

const styles = stylex.create({
  logo: {
    display: "inline-block",
    flexShrink: 0,
    backgroundColor: "currentColor",
    maskPosition: "center",
    maskRepeat: "no-repeat",
    maskSize: "contain",
  },
});
