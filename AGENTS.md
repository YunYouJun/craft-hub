# Craft Hub

## Ownership

- `packages/craft-hub` owns registry, discovery, trust, execution, Document Spaces, persistence, local API and CLI.
- `apps/runtime` composes the Node host, sidecar and OS adapters. Keep `src/worker.ts` and the optional `apps/runtime-macos` XPC broker fixture-only.
- `apps/macos` is the primary SwiftUI/AppKit host. Use public runtime APIs and share `apps/web` (Vue) between browsers and trusted WKWebViews. For host decisions follow [ADR 0017](docs/adr/0017-macos-native-primary-host-and-on-demand-runtime.md).

## Boundaries

- Discovery is read-only. Projects start untrusted. Require explicit trust to execute `command` + `args` with `shell: false` in the project directory. Cover discovery and trust/execution in runtime tests.
- Store user state in the OS Craft Hub data directory. Keep `.craft-hub/project.jsonc` declarative, validate with Zod, edit via JSONC AST and put third-party data under `extensions`.
- Keep organization-specific products, accounts, package scopes, registries, editors and intranet domains out of the runtime. Only `packages/craft-hub/catalogs/workstation.config.ts` is exempt. Regenerate it exclusively with `pnpm software-catalog:sync <software.config.ts>`.
- Preserve profiles. Stop temporary acceptance hosts and sidecars only by verified PID, executable and start time.
- Keep private packages private. Publishing requires explicit authorization.

Use workspace catalog dependencies, strict TypeScript, ESM, JSDoc on public runtime APIs and ESLint formatting. Prefer linear commits on `main`. Before handoff run the [required checks](CONTRIBUTING.md#quality-checks).
