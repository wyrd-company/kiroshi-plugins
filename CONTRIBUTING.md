# Contributing to Kiroshi Plugins

## Reporting an issue

Use [GitHub Issues](https://github.com/wyrd-company/kiroshi-plugins/issues) to report a bug or propose a plugin change. Include the plugin package name and version, the Kiroshi version when relevant, what you expected, what happened, and the steps or inputs needed to reproduce it.

## Setting up

Install [Task](https://taskfile.dev/) 3.55.0, [uv](https://docs.astral.sh/uv/) (which runs the pinned `rumdl` and `ryl` linters), [Lefthook](https://lefthook.dev/), Node.js 26.14.0 or newer, and the pnpm version pinned in [package.json](package.json). Then install git hooks and workspace dependencies:

```sh
lefthook install
pnpm install --frozen-lockfile
```

## Making a change

Create a branch from `main` and write commit messages in [Conventional Commits](https://www.conventionalcommits.org/) format. Keep prose unwrapped across Markdown and YAML files (one paragraph, list item, or YAML string per line), and run `task format` when editing documentation or configuration. Open a pull request against `main` describing what changed, linking any related issue, and summarizing how it was verified.

## Checking a change

Run `task check` before pushing to run the same checks as pull request CI. Use `task lint` for fast formatting and lint checks, `task test` for repository and package tests, `task build` for package builds, or `task audit` to check dependencies for known vulnerabilities. To run a single Node.js test file directly, pass it to `node --test`.

```sh
task check
```
