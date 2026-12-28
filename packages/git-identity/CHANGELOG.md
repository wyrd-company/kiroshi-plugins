# Changelog

## 0.3.0

### Breaking

- Enter your name, default email, emails for particular repository owners or hosts, and SSH public key in one form in **Settings → Plugins**. It starts with the name and email of your sign-in, and Kiroshi keeps what you enter for every computer you sign in from. A service owner can require the plugin and choose which of these each person has to fill in. On a server without the Git helper, the plugin's page says **One step left** and shows the command that installs it. Then it asks for a restart of T3 Code there, until T3 Code uses the helper.
  
  This version needs Kiroshi 0.5.0 or later, on the Controller and on each server. It takes nothing over from earlier versions: each person enters their identity once, and you install the helper again on each server with the command from the plugin's page. Identities in OpenBao, Vault or the `identities` setting are not read any more, and `KIROSHI_GIT_IDENTITY_BAO_PATH`, `KIROSHI_GIT_IDENTITY_BAO_MOUNT` and `KIROSHI_GIT_IDENTITY_CREATE_TRIGGER_IDENTITY` are gone. The plugin runs on servers alone, and needs one permission instead of two.

## 0.2.1

### Fixes

- The package now includes its changelog and carries the npm keyword `kiroshi-plugin`.

## 0.2.0

### Breaking

- Identities in OpenBao or Vault work in the Kiroshi container image without installing the `bao` command. The plugin now calls OpenBao itself, also over a Unix socket, and says what to check when it cannot. `KIROSHI_GIT_IDENTITY_BAO_CLI` is gone. The Controller no longer reads `~/.vault-token`, `BAO_AGENT_ADDR`, client certificates or `BAO_SKIP_VERIFY` for identities.

## 0.1.0

### Breaking

- Add the Git Identity plugin. Choose who your threads commit and push as once, in Settings → Plugins, and T3 Code threads on your paired servers get that author name, email and SSH key. OpenCode and Grok Build threads are not covered yet, because T3 Code does not tell their commands which thread they belong to.
