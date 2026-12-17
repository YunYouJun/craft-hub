# Craft Hub agent guide

Craft Hub is a local, cross-project developer workbench. The shared TypeScript runtime powers the CLI, browser UI, and native desktop host.

## Architecture

- `packages/craft-hub`: source of truth for project registry, capability discovery, trust, execution, Document Spaces, persistence, local API, and CLI.
- `apps/runtime`: shared Node host composition, sidecar, and OS adapters (`adapters/`); keep `src/worker.ts` fixture-only.
- `apps/macos`: primary SwiftUI/AppKit macOS host ([ADR 0017](docs/adr/0017-macos-native-primary-host-and-on-demand-runtime.md)), consuming public runtime APIs and embedding `apps/web` in `WKWebView` where needed.
- `apps/web`: Vue workbench for browsers and trusted embedded `WKWebView` views.
- `apps/desktop`: transitional Electron shell pending Stage 3 retirement after native residency, migration preflight, and release acceptance.
- `apps/runtime-macos`: optional isolated XPC runtime broker fixture.
- `examples/sample-project`: deterministic manual-test fixture.

Keep the runtime vendor-neutral and free of organization-specific product, account-system, package-scope, registry, editor, and intranet-domain names; run `pnpm check:public-boundary`. The sole exception is `packages/craft-hub/catalogs/workstation.config.ts`—never edit it manually, refresh via `pnpm software-catalog:sync <software.config.ts>`.

## Safety boundary

- Capability discovery is read-only; new projects default to `untrusted` and execution requires explicit trust.
- Execute commands as `command` + `args` with `shell: false` in the project working directory.
- Persist user state in the OS Craft Hub data directory; keep `.craft-hub/project.jsonc` declarative, Zod-validated, and edited via JSONC AST with third-party data under `extensions`.

## Conventions & verification

- Prefer linear commits on `main`; use `pnpm-workspace.yaml` catalog dependencies, ESM, strict TypeScript, JSDoc on public runtime APIs, and ESLint formatting (single quotes, no semicolons).
- Add discovery and trust/execution tests with runtime changes; clean up temporary acceptance hosts/sidecars by recorded PID, executable, and start time (never broad process-name kills) and preserve user profiles.
- Verify before handoff: `pnpm lint`, `pnpm typecheck`, `pnpm test --run`, and `pnpm build` (for native changes also run `pnpm lint:macos`, `swift test --package-path apps/macos`, and `pnpm build:macos`).
- Packages remain private during early alpha; publishing requires explicit authorization.
