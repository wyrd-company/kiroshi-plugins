---
git-identity: minor
---

Identities in OpenBao or Vault work in the Kiroshi container image without installing the `bao` command. The plugin now calls OpenBao itself, also over a Unix socket, and says what to check when it cannot. `KIROSHI_GIT_IDENTITY_BAO_CLI` is gone. The Controller no longer reads `~/.vault-token`, `BAO_AGENT_ADDR`, client certificates or `BAO_SKIP_VERIFY` for identities.
