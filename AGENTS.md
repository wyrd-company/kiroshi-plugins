# Kiroshi Plugins

This repository is a public pnpm monorepo for first-party [Kiroshi](https://github.com/wyrd-company/kiroshi) plugins published under `@wyrd-company/kiroshi-plugin-*`. Each plugin package develops, builds, and tests in isolation under `packages/` while sharing repository-wide linting, license policy, and supply-chain controls.

## Why this exists

- Keep first-party Kiroshi plugins decoupled from the core Kiroshi host and frontend derivation repository so plugins evolve and release on their own cadence.
- Provide one workspace with shared dependency security, license enforcement, formatting, and CI conventions for all `@wyrd-company/kiroshi-plugin-*` packages.

## Outcomes

- Every plugin package in `packages/` is self-contained, licensed under Apache-2.0, and publishable independently as `@wyrd-company/kiroshi-plugin-<name>`.
- All repository prose, examples, fixtures, and configuration remain public and product-general with no internal hostnames, local workspace paths, or private deployment details.
- Builds and checks stay reproducible and gated by `task check` with pinned toolchains, frozen lockfile installs, a 3-day release cooldown for every package except those we maintain (`@wyrd-company/*` and `@danielmarbach/mnemonic-mcp`), disabled install scripts by default, and offline Apache-2.0-compatible license verification.

## Glossary

- [Plugin](https://github.com/wyrd-company/kiroshi/blob/main/docs/terms/plugin.yml): An extension to Kiroshi that adds a view, an action, a background task, or a tool a coding agent can call.
- [Plugin package](https://github.com/wyrd-company/kiroshi/blob/main/docs/terms/plugin-package.yml): The npm distribution unit containing a plugin's browser bundle, JavaScript or WebAssembly backend, or both.
- [Extension point](https://github.com/wyrd-company/kiroshi/blob/main/docs/terms/extension-point.yml): A place where Kiroshi accepts a particular kind of addition from a plugin.
- [Contribution](https://github.com/wyrd-company/kiroshi/blob/main/docs/terms/contribution.yml): One addition a plugin registers with Kiroshi, such as a widget, an API operation, or a tool for coding agents.

## Orient

```tree
.
├── packages/   # Plugin packages (@wyrd-company/kiroshi-plugin-*), one directory per plugin
└── scripts/    # Repository-wide commit-message and offline license policy checks with unit tests, and Kiroshi's contract packages for the plugins' tests
```

- Checks: `task check`. [CONTRIBUTING.md](CONTRIBUTING.md) has the rest.
- Do not hand-edit `pnpm-lock.yaml`; update it through `pnpm install` with the pinned pnpm version from `package.json`.

## Thar be Dragons

- This repository is public: keep all documentation, tests, fixtures, and configuration product-general, with no internal hostnames, private deployment details, or local workspace paths.
- When adding a plugin under `packages/`, include its `Taskfile.yml` from the root [Taskfile.yml](Taskfile.yml) with `dir:` set to the package folder; omitting `dir:` runs the package's tasks from the repository root.
