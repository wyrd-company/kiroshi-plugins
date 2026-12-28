# Git Identity for Kiroshi

Kiroshi plugin that gives T3 Code threads their user's Git author, email, and SSH key

Enter your name, email and SSH public key once, in **Settings → Plugins** in T3 Code Desktop. Threads you open on a connected T3 Code server then commit with that name and email, and push with that SSH key. Coding agents run plain `git`, and nothing is set up for each person on each server. Two agents, OpenCode and Grok Build, are [not covered yet](#which-agents-are-covered).

![The form that sets up Git Identity, with a name, a default email, an SSH public key and an email for one owner](https://raw.githubusercontent.com/wyrd-company/kiroshi-plugins/main/packages/git-identity/assets/form.png)

## How it works

- Each person has one identity: a name, a default email, emails for particular repository owners or hosts, and an SSH public key. The Kiroshi Controller keeps it with their settings, so it is there on every computer they sign in from. None of it is secret.
- When you open a thread, or when it is created if the server allows that, the Kiroshi Agent beside the T3 Code server saves your identity for that thread in a file.
- A small helper on the server, a program named `git` in front of the real one, reads that file. In a T3 Code thread, commands that write commits or publish them use the thread's identity, and stop with instructions if it has none. Other commands, and Git outside a thread, run unchanged.

Private SSH keys never leave your SSH agent.

### What still uses the server's own Git configuration

- **Pushes and pulls over HTTPS.** They log in with the credentials that Git on the server finds, such as its credential helper. Only the author and committer are the thread's. Use SSH remotes if the login must be the user's too.
- **SSH, when the identity has no SSH public key.** Pushes and pulls then use the server's own keys. The thread details card says whether its identity has a key.
- **The rest of the server's SSH configuration.** Git asks SSH for the identity's key, but SSH still reads the server's configuration. If that names a key or certificate for the host (`IdentityFile`, `CertificateFile`), SSH can log in with it instead, even when the identity's key is available. If the thread's key file is missing, SSH can try the server's default keys. The push then goes out as the server's account. If the configuration shares connections (`ControlMaster`), a push can reuse an open one and goes out as whoever opened it, which can be another thread's user. Leave these settings out for hosts that threads push to.
- **`git fetch` and annotated tags.** The thread's identity is for commits, pushes and pulls. `git fetch` connects with the server's own SSH configuration, and `git tag -a` names the server's account as the tagger.
- **Commit signing.** The identity's SSH key is for pushing and pulling only. If the server's configuration signs commits (`commit.gpgSign`), Git signs them with the key set there (`user.signingKey`), even when it belongs to another account. The commit then has the thread's name and someone else's signature. Turn signing off for threads if that is not what you want.
- **Add-on commands**, such as `git subtree`, and **hooks of commands that need no identity**, such as a `post-checkout` hook. Git runs them in a way that goes around the helper, so commits they make get the server's name, without a warning ([issue](https://github.com/wyrd-company/kiroshi-plugins/issues/6)). Hooks of `git commit` and other commands that need an identity do get the thread's name.

### Which agents are covered

The helper finds the thread by the `T3CODE_THREAD_ID` variable, which T3 Code sets for the commands an agent runs. T3 Code 0.1.17 does that for some agents only:

| Agent | Git runs as |
| --- | --- |
| Claude Code, Codex, Antigravity, Kiro, Muse Code, Pi, fx, ACP agents, and T3 Code's own terminals | The thread's identity. |
| OpenCode and Grok Build | The server's own Git configuration, without a warning ([issue](https://github.com/wyrd-company/kiroshi-plugins/issues/7)). |

To check an agent, ask it to run `echo "$T3CODE_THREAD_ID"` in a thread. If that prints nothing, the thread is not covered.

## Prerequisites

- [Kiroshi](https://github.com/wyrd-company/kiroshi) 0.5.0 or later, on the Controller and as the Kiroshi Agent of each T3 Code server. An earlier version cannot run this plugin.
- T3 Code 0.1.17 or later on each server, with Bash, Git and `ps`, and Node.js 26.14 or later with npm to install the helper.
- An SSH agent that the server's threads can reach, such as a forwarded one, if people enter an SSH key.

## Install the plugin

As the service owner, open `/controller` on your Kiroshi service:

1. Choose **Add plugin**, then **View** beside `@wyrd-company/kiroshi-plugin-git-identity`.
2. Keep **Everywhere it can run**, which is each T3 Code server.
3. To have everyone set it up, choose **Required**. Kiroshi then asks each person for their name, default email and SSH public key. You can change which of them are required, and [put the setup before everything else](https://github.com/wyrd-company/kiroshi/blob/main/docs/user/manage-plugins-and-policies.md#require-a-plugin-and-check-who-has-finished), on the plugin's **People** view.
4. Choose **Add**. The plugin's page then says **One step left** beside each server that needs [the helper](#install-the-helper-on-each-server).

## Install the helper on each server

On the plugin's page, choose **Show it** beside the server, and copy the command. Run it on that server as the account that runs T3 Code. It is these two lines, with your version of the plugin and the folder that the server's Kiroshi Agent uses:

```sh
npm install --global @wyrd-company/kiroshi-plugin-git-identity@<version>
KIROSHI_GIT_IDENTITY_STATE_DIR='<state folder>' kiroshi-git-identity install
```

Then choose **Check again**, and **Show it** once more. The page asks you to restart T3 Code on the server, because it finds the helper when it starts:

- As a [background service](https://github.com/pingdotgg/t3code/blob/main/docs/user/background-service.md), with `t3 service restart`.
- As the desktop app, by quitting and opening it.
- Otherwise, by restarting what runs it, such as its container.

A few seconds later, choose **Check again** once more, and nothing is left to do. A restarted T3 Code calls Git by itself, and the helper tells the page then. On a server without a project, that happens when somebody opens T3 Code with it.

`kiroshi-git-identity install` adds a few lines, marked as those of Git Identity, to the end of the profile of the account's shell, `~/.zshrc` for zsh, and `~/.bash_profile`, `~/.bash_login` or `~/.profile` for Bash. T3 Code takes its `PATH` from there, so its threads find the helper before the real `git`. The command then looks in a new shell, and takes its lines out again when that one does not find the helper. It changes nothing else in the file, and leaves a profile alone that it cannot read or that belongs to another account. In that case, and with another shell, put the folder that the command names first on its `PATH` yourself, and run the command again.

### Remove the helper

Run these commands as the account that runs T3 Code. The first one takes its lines out of the profile again, and the plugin's page then asks for the helper:

```sh
KIROSHI_GIT_IDENTITY_STATE_DIR='<state folder>' kiroshi-git-identity uninstall
npm uninstall --global @wyrd-company/kiroshi-plugin-git-identity
```

Then restart T3 Code on the server. When you delete the helper by hand instead, the page goes on saying that nothing is left to do, and [threads commit as the server](#troubleshooting).

### When the Agent runs under another account

By default the Agent and the threads share one account and one folder, `~/.local/state/kiroshi-git-identity`, that only this account can read. If the Agent runs in a container or under a service account:

1. Create a group and put both accounts in it. For an Agent in a Docker container, that is `--group-add <group ID>`.
2. Create a folder that the Agent's account owns, with that group and mode `2750`. Threads can read what the Agent writes there, and cannot change it. The Agent uses no folder for identities that another account owns. For an Agent with user ID `10001`, as in the Kiroshi container image:

   ```sh
   sudo install -d -o 10001 -g <group> -m 2750 /srv/kiroshi-git-identity
   ```

3. Mount the folder at the same path for both, and set `KIROSHI_GIT_IDENTITY_STATE_DIR` to that path for both.
4. Set `KIROSHI_GIT_IDENTITY_GROUP_READABLE=1` for the Agent. Without it, the Agent closes the folder to the group.

In this folder, the Agent makes one that the group can write, `helper`. The helper says there that it is installed and used. No identity is read from it.

## Enter your identity

When your team requires the plugin, T3 Code asks you for these details and for one permission, reading its own settings. Otherwise turn the plugin on in **Settings → Plugins**, allow it there and fill them in. Nobody else can fill them in for you.

| Setting | Meaning |
| --- | --- |
| Name | The author and committer name. The form starts with the name of your sign-in. |
| Default email | The email to use when no owner or host below matches. The form starts with the email of your sign-in. |
| Email for specific owners or hosts | Optional. An email for a repository owner, such as `acme`, or for a host, such as `gitlab.com`. An owner wins over a host. |
| SSH public key | One OpenSSH public key: the line in the file whose name ends in `.pub`. Git asks SSH to push and pull with the matching key in the SSH agent. [The server's SSH configuration](#what-still-uses-the-servers-own-git-configuration) can make it use another. |

A thread gets your identity once you have a name and an email. Without an SSH public key, pushes use the server's own SSH configuration.

The email follows the remote that a push would go to, not always `origin`. A branch that tracks another local branch has no remote of its own, so the usual ones count: `remote.pushDefault`, then `origin`, then the only remote.

The owner is the first part of the repository's path, such as `acme` in `github.com/acme/app`. On a host that puts something else first, enter an email for the host. In Azure DevOps the owner is the organization, also in its older `https://acme.visualstudio.com/...` addresses.

### If your team kept identities in OpenBao or in an `identities` setting

Versions before 0.3.0 read a list of identities from OpenBao, Vault or the `identities` setting. This version reads none of them, and takes nothing over:

1. Ask each person to enter their identity as above. Requiring the plugin asks them for you.
2. Remove `KIROSHI_GIT_IDENTITY_BAO_PATH` and `KIROSHI_GIT_IDENTITY_BAO_MOUNT` from the Controller, and `KIROSHI_GIT_IDENTITY_CREATE_TRIGGER_IDENTITY` from the Agents. Remove `BAO_ADDR` and `BAO_TOKEN` too if only this plugin used them, and revoke the token.
3. Delete the secrets from OpenBao when nothing else reads them.
4. On each server, install the helper of this version, and choose **Use my identity** in threads that you go on with.

What is left of the old settings in Kiroshi has no effect.

## Choose when threads get an identity

**Automatic thread binding** in **Settings → Plugins** has three choices:

| Choice | A thread gets your identity |
| --- | --- |
| `on-thread-open`, also when not set | When you open it in Desktop. |
| `on-thread-created` | As soon as it is created, on servers that allow it. On others, when you open it. |
| `manual` | When you choose **Use my identity** in the thread details card. |

A server cannot tell whose new thread it is. Allow `on-thread-created` only on a server that one person uses, by setting `KIROSHI_GIT_IDENTITY_ALLOW_CREATE_TRIGGER=1` for its Agent. Remove that setting before anyone else connects to the server, or a new thread can get the wrong person's identity.

A thread keeps the identity it has, also when you change your settings. **Use my identity** in its details card gives it yours, as your settings have it now.

### Threads that agents start

A thread that another thread started may never be opened in Desktop. It can take its parent's identity, when the Agent and the threads share one account:

```sh
kiroshi-git-identity copy --from <parent-thread-id>
```

## Environment variables

| Variable | Set it for | Meaning |
| --- | --- | --- |
| `KIROSHI_GIT_IDENTITY_STATE_DIR` | Agent and threads | State folder. Default `$XDG_STATE_HOME/kiroshi-git-identity`, or `~/.local/state/kiroshi-git-identity`. |
| `KIROSHI_GIT_IDENTITY_GROUP_READABLE` | Agent | `1` lets the folder's group read it, and write into its folder `helper`. |
| `KIROSHI_GIT_IDENTITY_ALLOW_CREATE_TRIGGER` | Agent | `1` allows binding threads as they are created. |
| `KIROSHI_REAL_GIT` | Threads | Full path of the real `git`. Default: the next one on `PATH`. |

## Troubleshooting

| What you see | What to do |
| --- | --- |
| `'commit' needs a Git identity, and this T3 Code thread … has none yet` | Enter your name and email in **Settings → Plugins** if you have not. Choose **Use my identity** in the thread details card, then run the command again. An agent's first command can run before the thread is bound. |
| `this account cannot read …` | Share the state folder, as [above](#when-the-agent-runs-under-another-account). |
| The plugin's page still asks for the command after you ran it | Read what the command said. It has to run with the state folder that the page names. |
| The plugin's page still asks for a restart after you restarted T3 Code | T3 Code does not find the helper. Open T3 Code with this server once. If the step stays, run the command that its text names as the account that runs T3 Code, not as another one, and check that T3 Code itself has `KIROSHI_GIT_IDENTITY_STATE_DIR` when the Agent has it. |
| The plugin's page says **Running, not checked**, or threads get no identity, on a server with a shared state folder | The Agent's account has to own the state folder and the folders `threads` and `keys` in it. Delete those that another account made. |
| Commits use the server's own Git configuration | The helper is gone, such as after somebody deleted it or a version manager changed Node.js, or the agent is [not covered](#which-agents-are-covered). In the thread, `command -v git` prints a path that ends in `shim/git`, and `echo "$T3CODE_THREAD_ID"` prints the thread. If the first does not, run the [helper's command](#install-the-helper-on-each-server) again. |
| Commits by `git subtree`, another add-on command or a hook use the server's own Git configuration | These are [not covered yet](#what-still-uses-the-servers-own-git-configuration). |
| A commit has the thread's name, but another account's signature | The server's configuration [signs commits](#what-still-uses-the-servers-own-git-configuration) with its own key. |
| `Permission denied (publickey)` on a push or pull | The SSH agent does not hold the identity's key, or the Git host does not accept it. Check from the thread that `ssh-add -L` lists it. An `IdentityAgent` in the server's SSH configuration replaces the agent in the thread's `SSH_AUTH_SOCK`. |
| A push or pull uses another account's SSH key | The server's SSH configuration [names a key or shares a connection](#what-still-uses-the-servers-own-git-configuration) for the host, or the thread's key file is missing from the state folder. Choose **Use my identity** in the thread details card to write the file again. |
| `Server offline` in the thread details card | The server's Kiroshi Agent is not connected. Threads that already have an identity keep working. |
