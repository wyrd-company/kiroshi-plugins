# Plugin packages

Each Kiroshi plugin lives in its own directory under `packages/` and publishes independently to npm as `@wyrd-company/kiroshi-plugin-<name>`.

| Package | Plugin |
| --- | --- |
| [broam](broam/README.md) | Shows and divides AI provider weekly budgets through Broam, and groups and filters threads by budget and type of work |
| [git-identity](git-identity/README.md) | Gives supported T3 Code threads their user's Git author, email, and SSH key |
| [quick-prompts](quick-prompts/README.md) | Saves prompts, shares them with your team, and inserts them in the T3 Code message box |

## Package conventions

- Declare `"license": "Apache-2.0"` and compatible runtime ranges in `package.json`.
- Include a package-local `README.md` describing installation, configuration, and usage for that plugin.
- Include a package-local `Taskfile.yml` and register it under `includes:` in the repository root [Taskfile.yml](../Taskfile.yml) with `dir:` set to the package directory so package tasks run from the package root.
