# Model provider logos

One-color logos of the model providers Pi can sign in to, drawn by `components/ProviderMark.tsx` in the text color.
A file is named after a Pi provider id; an id with a suffix uses its first part's logo (`openai-codex` → `openai`,
`qwen-token-plan-cn` → `qwen`). A provider without one gets the generic processor icon.

They come from [models.dev](https://github.com/anomalyco/models.dev) (`providers/<id>/logo.svg`, MIT License,
Copyright (c) 2025 models.dev), commit `51a790d62399b587a27ed21a322532f26bec29ba`, renamed to Pi's ids:
`ant-ling` ← `bailing`, `cloudflare` ← `cloudflare-ai-gateway`, `fireworks` ← `fireworks-ai`, `kimi` ←
`kimi-code-plan-global`, `qwen` ← `alibaba`, `together` ← `togetherai`. The logos are their owners' trademarks; they
are used to name each provider and imply no endorsement.
