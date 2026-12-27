# Changelog

## 0.2.1

### Fixes

- The package now includes its changelog and carries the npm keyword `kiroshi-plugin`.

## 0.2.0

### Breaking

- Identities in OpenBao or Vault work in the Kiroshi container image without installing the `bao` command. The plugin now calls OpenBao itself, also over a Unix socket, and says what to check when it cannot. `KIROSHI_GIT_IDENTITY_BAO_CLI` is gone. The Controller no longer reads `~/.vault-token`, `BAO_AGENT_ADDR`, client certificates or `BAO_SKIP_VERIFY` for identities.

## 0.1.0

### Breaking

- Add the Git Identity plugin. Choose who your threads commit and push as once, in Settings → Plugins, and T3 Code threads on your paired servers get that author name, email and SSH key. OpenCode and Grok Build threads are not covered yet, because T3 Code does not tell their commands which thread they belong to.
