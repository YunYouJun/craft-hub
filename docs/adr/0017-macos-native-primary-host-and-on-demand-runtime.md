# ADR 0017: macOS native primary host, Electron retirement, and on-demand runtime

Date: 2026-12-17. Status: accepted for implementation.

Supersedes the Electron-primary and Augma-companion split in [ADR 0014](./0014-keep-electron-and-use-an-optional-resident-companion.md) and the Electron-specific assumptions of [ADR 0015](./0015-use-an-on-demand-shared-runtime-for-cloud-capture.md). Builds on [0006-separate-marketplace-plugins-from-host-plugins.md](./0006-separate-marketplace-plugins-from-host-plugins.md) and [ADR 0016](./0016-document-spaces-and-host-workbenches.md).

## Context

Maintaining Electron alongside an optional resident companion (`Augma`) and the historical `apps/macos` candidate split user focus and duplicated host maintenance. Keeping Electron resident solely for quick capture, menu-bar access, and instant availability adds heavy Chromium process overhead, discouraging always-on daily use. At the same time, [ADR 0016](./0016-document-spaces-and-host-workbenches.md) added Document Spaces (`document-spaces.json`, Tiptap editor, host workbenches) rendered in the shared Vue UI (`apps/web`).

## Decision

1. **macOS-first primary host (`apps/macos`)**:
   - Promote the SwiftUI/AppKit client (`apps/macos`) to the sole macOS desktop host.
   - Retire Electron (`apps/desktop`) in staged fashion: extract shared runtime and validate lightweight residency, offline profile migration preflight, and signed release/link-handover acceptance before deleting the Electron shell and packaging pipeline in Stage 3.
   - Retain `apps/web` for the CLI browser workbench and trusted embedded `WKWebView` surfaces (environment profiles, source connections, configuration views, Document Spaces, and host-contributed workbenches).
   - Render the Environment sidebar and machine checks in SwiftUI. Read the runtime's public inspection snapshot and integration declarations on demand. The browser retains the complete environment workflow. Embedded pages hide their secondary sidebar when the host advertises `/environment` in its primary routes.

2. **Shared host runtime extraction (`apps/runtime`)**:
   - Move non-Electron runtime composition, sidecar entrypoint, and shared fixtures/tests from `apps/desktop` into `apps/runtime`, isolating platform-specific services under `apps/runtime/src/adapters/`.
   - Keep `apps/runtime/src/worker.ts` fixture-only and independently buildable without eagerly importing production plugins or Darwin adapters.

3. **Lightweight always-resident lifecycle (Option 3A first)**:
   - Keep `apps/macos` resident as pure Swift/AppKit (menu bar, command palette, quick capture, cached read models) while disposing `WKWebView` on window close and draining the Node sidecar when idle.
   - Gate idle drain via a runtime-authoritative activity lease state machine (`stopped -> starting -> ready -> active -> idle -> draining -> stopped`) covering PTYs, commands, agent tasks, installations, cloud writes, auth flows, backups, and SSE subscriptions.
   - Implement generation-scoped `WKWebView` session renewal over the private native channel so reopening the window against a still-running sidecar never reuses a consumed one-time bootstrap token.
   - Protect unsaved web state (including Document Spaces `draftDirty` and unresolved conflicts) and in-flight auth before disposing a trusted WebView.
   - Retain `apps/runtime-macos` as an optional isolated multi-client XPC broker if separate processes ever require concurrent live writes.

4. **Data continuity, identity reset, and Augma companion retirement**:
   - Decouple display name, bundle identifier, and storage root; keep a distinct, non-overlapping native storage root (such as `Craft Hub Native`) compatible with transactional offline migration (`packages/craft-hub/src/profile-migration.ts`, including `document-spaces.json`).
   - Retire the live Electron↔Native Mach/XPC Keychain identity-transfer stack immediately; allow direct native re-authentication / explicit device-identity reset instead of paired-host key sealing.
   - Retire the Electron-owned `Today Summary` export for Augma once native residency is in place rather than porting it to `apps/macos`.

5. **Two-tier cross-platform plugin UI & future Windows readiness**:
   - Keep Tier 1 declarative Marketplace packages ([0006-separate-marketplace-plugins-from-host-plugins.md](./0006-separate-marketplace-plugins-from-host-plugins.md)) code-free and rendered natively by each host.
   - Gate Tier 2 sandboxed executable WebView plugins behind a dedicated Stage 4 security ADR: separate trust class, explicit install/upgrade permissions, non-shared storage/cookie isolation (never relying on loopback port separation alone), and zero exposure of `DesktopBridge` or workbench credentials.
   - Keep `packages/craft-hub`, `apps/runtime`, and plugin contracts platform-neutral with green Windows CI so a future dedicated Windows client (WinUI 3 + `WebView2`) can adopt the same runtime.

## Consequences

- macOS gets one unified always-resident native host without Chromium memory overhead.
- Removing live Mach/XPC Keychain transfer eliminates a complex cross-host security surface while transactional offline profile migration preserves local workspace state and requires explicit personal-cloud re-auth.
- Keeping `apps/web` preserves Document Spaces and complex shared pages without blocking native residency behind a full UI rewrite.
