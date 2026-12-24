# Contributing to Kiroshi Plugins

## Reporting an issue

Use [GitHub Issues](https://github.com/wyrd-company/kiroshi-plugins/issues) to report a bug or propose a plugin change. Include the plugin package name and version, the Kiroshi version when relevant, what you expected, what happened, and the steps or inputs needed to reproduce it.

## Setting up

Open the repository in its Dev Container ([.devcontainer/devcontainer.json](.devcontainer/devcontainer.json)), which installs Node.js, pnpm, [Task](https://taskfile.dev/), [uv](https://docs.astral.sh/uv/), and [Lefthook](https://lefthook.dev/), activates git hooks, and installs locked workspace dependencies automatically.

To set up without the Dev Container, install Task 3.55.0, uv (which runs the pinned `rumdl` and `ryl` linters), Lefthook, Node.js 26.14.0 or newer, and the pnpm version pinned in [package.json](package.json), then run:

```sh
lefthook install
pnpm install --frozen-lockfile
```

## Making a change

Create a branch from `main` and write commit messages in [Conventional Commits](https://www.conventionalcommits.org/) format. Keep prose unwrapped across Markdown and YAML files (one paragraph, list item, or YAML string per line), and run `task format` when editing documentation or configuration. Open a pull request against `main` describing what changed, linking any related issue, and summarizing how it was verified.

A change that users of a plugin will notice also needs a change intent, which holds its changelog text. Write it with the [Intentional CLI](https://github.com/wyrd-company/intentional-cli), naming the package's release unit from [.intentional/config.yml](.intentional/config.yml), and commit it with the change:

```sh
intentional add --release-unit git-identity:minor --message "Describe what users can now do."
```

## Checking a change

Run `task check` before pushing to run the same checks as pull request CI. Use `task lint` for fast formatting and lint checks, `task test` for repository and package tests, `task build` for package builds, or `task audit` to check dependencies for known vulnerabilities. To run a single Node.js test file directly, pass it to `node --test`.

```sh
task check
```

## Releasing

Each push to `main` that passes the checks and carries change intents starts a release: the [Version workflow](.github/workflows/version.yml) commits the new versions and changelogs and tags them, and the [Release workflow](.github/workflows/release.yml) builds, tests and publishes to npm. Nobody approves it in between, so merging such a change is the decision to release. npm accepts a new package only after a [one-time setup](https://intentional.foo/docs/release/adopt/#first-publish-bootstrap-for-npm): a placeholder version, and a trusted publisher with the workflow filename `release.yml`, no environment name, and direct publishing (`npm publish`) allowed. [Intentional Release](https://intentional.foo/docs/release/release-chain/) writes these workflows, so change them by updating its template and not by hand.
