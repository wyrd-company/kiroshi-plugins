---
git-identity: major
---

**Update Kiroshi first.** This plugin requires Kiroshi 0.7.0 or later. Update the Controller, then every Agent, then the plugin. Kiroshi 0.6.1 reports the new plugin as “damaged” and keeps the previous version if one is installed.

Show as whom a thread commits in one row of the thread details, which opens to the email and the SSH key. **Use my identity** is there only when the thread has something else. The text below the sidebar's icons is gone. A thread gets its identity when somebody opens it, also with the thread details closed, and a new one before its first message leaves. Forked and delegated threads take over the identity of the thread they came from, before anybody opens them. When something fails, the row says in plain words what and why, and tries again on a press. It works with the long IDs of delegated and forked threads.

The plugin now says itself whether you are ready, and refuses a private key in words without storing it. You can show the name below the message box, switch a thread from its menu in the sidebar, and still filter and group threads by Git identity. The value on each row of the thread list is gone.

Your details, settings and threads stay as they are. **If your team pushes over HTTPS,** turn on **Let people go on without an SSH key** on the plugin's page right after the update, because a person needs an SSH public key otherwise. Without one, new threads get no identity, the row says **SSH key missing**, and Git refuses to commit there. `KIROSHI_GIT_IDENTITY_ALLOW_CREATE_TRIGGER` has no effect any more, and **On thread created** now does the same as **On thread open**. Run the helper's command again on each server when you can: the new helper finds the identity of a thread that came from another one when an agent's first command is faster than Kiroshi.
