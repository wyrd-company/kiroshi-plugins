---
git-identity: major
---

Enter your name, default email, emails for particular repository owners or hosts, and SSH public key in one form in **Settings → Plugins**. It starts with the name and email of your sign-in, and Kiroshi keeps what you enter for every computer you sign in from. A service owner can require the plugin and choose which of these each person has to fill in. On a server without the Git helper, the plugin's page says **One step left** and shows the command that installs it.

This version needs Kiroshi 0.4.1 or later, on the Controller and on each server. It takes nothing over from earlier versions: each person enters their identity once, and you install the helper again on each server with the command from the plugin's page. Identities in OpenBao, Vault or the `identities` setting are not read any more, and `KIROSHI_GIT_IDENTITY_BAO_PATH`, `KIROSHI_GIT_IDENTITY_BAO_MOUNT` and `KIROSHI_GIT_IDENTITY_CREATE_TRIGGER_IDENTITY` are gone. A state folder that the Agent shares with another account needs mode `3770`. The plugin runs on servers alone, and needs one permission instead of two.
