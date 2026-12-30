# Contributing to Craft Hub

Follow the [development setup](README.md#develop) and [architecture and safety rules](AGENTS.md). Consult [CONTEXT.md](CONTEXT.md) for domain vocabulary and [ADRs](docs/adr) for decision history.

## Quality checks

Before handoff run the workspace checks. Lint includes `pnpm check:public-boundary`.

```bash
pnpm lint
pnpm typecheck
pnpm test --run
pnpm build
```

For native changes also run the following from the repository root.

```bash
pnpm lint:macos
swift test --package-path apps/macos
pnpm build:macos
```

Before opening a pull request also run `pnpm docs:build` and `pnpm audit --prod`. Keep commits scoped and explain the user-visible reason for the change.

## Security reports

Do not disclose suspected vulnerabilities in an issue or pull request. Follow [SECURITY.md](./SECURITY.md) instead.
