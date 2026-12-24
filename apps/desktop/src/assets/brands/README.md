# Logos of the services integrations connect to

Shown in Settings → Integrations by `views/mcp/IntegrationLogo.tsx`, unchanged and in their own colors, on a white tile.
A file is named after a brand of `src/shared/integration-brand.ts`, which says what integration belongs to it. To add
one, add both.

Most come from [SVG Logos](https://github.com/gilbarbara/logos) by Gil Barbara (CC0 1.0), as packaged in
`@iconify-json/logos` 1.2.21, under the same names without `-icon` (`linear` ← `linear-icon`). Only marks that can be
told apart at 18 px are here, no wordmark that is too small to read. `mobbin`, `revenuecat` and `context-dev` are not in
it: they are the icons those services publish on their own websites (`context-dev` with its square's corners rounded).
The logos are their owners' trademarks; they are used to name each service and imply no endorsement.
