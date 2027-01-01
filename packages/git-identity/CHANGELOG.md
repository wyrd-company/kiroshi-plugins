# Changelog

## 0.4.0

### Breaking

- **Update Kiroshi first.** This plugin requires Kiroshi 0.7.0 or later. Update the Controller, then every Agent, then the plugin. Kiroshi 0.6.1 reports the new plugin as “damaged” and keeps the previous version if one is installed.
  
  Show as whom a thread commits in one row of the thread details, which opens to the email and the SSH key. **Use my identity** is there only when the thread has something else. The text below the sidebar's icons is gone. A thread gets its identity when somebody opens it, also with the thread details closed, and a new one before its first message leaves. Forked and delegated threads take over the identity of the thread they came from, before anybody opens them. When something fails, the row says in plain words what and why, and tries again on a press. It works with the long IDs of delegated and forked threads.
  
  The plugin now says itself whether you are ready, and refuses a private key in words without storing it. You can show the name below the message box, switch a thread from its menu in the sidebar, and still filter and group threads by Git identity. The value on each row of the thread list is gone.
  
  Your details, settings and threads stay as they are. **If your team pushes over HTTPS,** turn on **Let people go on without an SSH key** on the plugin's page right after the update, because a person needs an SSH public key otherwise. Without one, new threads get no identity, the row says **SSH key missing**, and Git refuses to commit there. `KIROSHI_GIT_IDENTITY_ALLOW_CREATE_TRIGGER` has no effect any more, and **On thread created** now does the same as **On thread open**. Run the helper's command again on each server when you can: the new helper finds the identity of a thread that came from another one when an agent's first command is faster than Kiroshi.

### Features

- Let an agent give its own thread the Git identity of the person who signed its [Kynes](https://github.com/wyrd-company/kynes) token. The agent runs `kiroshi-git-identity register`, and nobody has to open the thread. A service owner names the operators once, each with the email that they sign in with. The identity ends when the token expires or is revoked, or when an owner takes the operator off the list, which the helper checks before each command that commits or publishes. A token never replaces an identity that a person chose, but it does replace the record of an agent's own bot. It counts for its own thread alone. The row in the thread details says **Token** after the name. On a server without the command `kynes`, nothing changes. Run the helper's command again on each server that agents register threads on.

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
