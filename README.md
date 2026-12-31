# Kiroshi Plugins

Plugins for Kiroshi

This pnpm monorepo holds first-party plugins for [Kiroshi](https://github.com/wyrd-company/kiroshi). Each plugin lives in its own folder under `packages/` and publishes independently to npm as `@wyrd-company/kiroshi-plugin-<name>`.

## Components

Plugin packages live under [packages/](packages/README.md). Each package carries its own `README.md`, tests, and `Taskfile.yml` included from the repository root [Taskfile.yml](Taskfile.yml).

- [Bookmarks](packages/bookmarks/README.md) keeps links with a T3 Code thread, for everyone who works in it and for its coding agents.
- [Git Identity](packages/git-identity/README.md) gives T3 Code threads their user's Git author, email, and SSH key.
- [Quick Prompts](packages/quick-prompts/README.md) saves prompts, shares them with your team, and inserts them in the T3 Code message box.

## Credits

- [Kiroshi](https://github.com/wyrd-company/kiroshi) defines the plugin host service, frontend extension points, and plugin package contracts that plugins in this repository target.
