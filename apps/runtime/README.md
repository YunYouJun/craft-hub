# Shared Node host

`src/host-runtime.ts` composes the production runtime and host plugins. The macOS app starts `src/sidecar.ts` on demand. Keep OS-specific integrations in `src/adapters/`.

## Browser returns from work sources

The system browser does not share the embedded workbench session. The loopback host accepts a GET to `/api/integrations/<id>/callback` with one nonempty `state` and either a `code` or an `error`. The runtime matches the pending authorization to the integration and consumes it once. The response grants no workbench session. The native app checks connection status through its own authenticated API client.

## Isolated acceptance worker

Only the `src/worker.ts` entrypoint uses the fake capture provider for broker acceptance. Keep it independent of production plugins, credentials and platform adapters.

`src/worker.ts` receives bounded JSON lines from its parent broker. GUI connections are not its parent; losing a GUI does not close the pipe. The worker holds an exclusive profile lease, writes a durable attempt journal before dispatch, and exits after 30 seconds without leases by default. Broker EOF aborts in-flight transports, preserves uncertainty and starts bounded shutdown. The host enforces a five-second final shutdown deadline.

The core owns request validation, review binding, leases and durable receipt recovery. The fake provider owns only local fixture writes and explicit slow/hang/lost-reply targets.

Build this host and its dependencies with `pnpm --filter @craft-hub/runtime... build`. Run the isolated macOS acceptance with `pnpm test:shared-runtime`; see [the macOS broker](../runtime-macos/README.md) and [the design/status](../../docs/plans/on-demand-shared-runtime.md).
