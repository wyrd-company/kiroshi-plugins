# Git Identity for Kiroshi

Kiroshi plugin that gives T3 Code threads their user's Git author, email, and SSH key

Enter your name, email and SSH public key once. Threads that you open on a connected T3 Code server then commit with that name and email, and push with that SSH key. Coding agents run plain `git`, and nothing is set up for each person on each server. Two agents, OpenCode and Grok Build, are [not covered yet](#which-agents-are-covered).

![The thread details with the row of Git Identity below T3 Code's own rows. It says that the thread commits as Ana Lee, is open to show the email and that an SSH key is set, and has a button to use your own identity](https://raw.githubusercontent.com/wyrd-company/kiroshi-plugins/main/packages/git-identity/assets/row.png)

## Use it

Each thread has one identity, and everyone who works in the thread sees the same one.

- **A thread that you start** gets yours, before the agent gets your first message.
- **A thread that was forked, or that an agent delegated,** takes over the identity of the thread it came from. Nobody has to open it. When that thread has none, the one before it counts, and so on. It keeps what it took when the other thread changes later. A record that another program wrote for one thread is not taken over, and nothing from before it.
- **Any other thread** without an identity gets that of the person who opens it first.

The row in the thread details says as whom the thread commits. Press it for the email and whether an SSH key is set.

- **The thread has somebody else's identity:** choose the button with the person and the check mark, **Use my identity**. The thread's next commits and pushes are then yours. The button also shows on your own name after you changed your details, because a thread keeps what it has until you say otherwise. While an agent's [Kynes token](#let-agents-register-their-own-threads) decides, the button says **Use my identity after the token**.
- **The row says what is missing,** such as **SSH key missing**: you have not entered everything that a commit needs. Press the row to enter it in Settings. Until then, Git refuses to commit in this thread.
- **The row says that the identity was not saved:** choose **Try again**. The row's tooltip says what is wrong and who can help.

In the sidebar, a right click on a thread that has somebody else's identity offers **Use my Git identity** too, once you have opened the thread in this window. The menu for filtering and grouping threads can do both by Git identity.

To see the name below the message box as well, or to hide the row, open **Settings → Plugins → Git Identity** and use the switches under **Where it shows**.

## How it works

- Each person has one identity: a name, a default email, emails for particular repository owners or hosts, and an SSH public key. The Kiroshi Controller keeps it with their settings, so it is there on every computer they sign in from. None of it is secret.
- When a thread is started, forked, delegated or opened, the Kiroshi Agent beside the T3 Code server saves its identity in a file, unless it has one already.
- A small helper on the server, a program named `git` in front of the real one, reads that file. In a T3 Code thread, commands that write commits or publish them use the thread's identity, and stop with instructions if it has none. Other commands, and Git outside a thread, run unchanged.

Private SSH keys never leave your SSH agent.

### What still uses the server's own Git configuration

- **Pushes and pulls over HTTPS.** They log in with the credentials that Git on the server finds, such as its credential helper. Only the author and committer are the thread's. Use SSH remotes if the login must be the user's too.
- **SSH, when the identity has no SSH public key.** Pushes and pulls then use the server's own keys. The row in the thread details opens to say whether its identity has a key.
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

- [Kiroshi](https://github.com/wyrd-company/kiroshi) 0.7.0 or later, on the Controller and as the Kiroshi Agent of each T3 Code server. An Agent of 0.6 cannot run this version. [Updating from 0.3.0](#update-from-030) says in which order to go.
- T3 Code 0.1.17 or later on each server, with Bash, Git and `ps`, and Node.js 26.14 or later with npm to install the helper.
- An SSH agent that the server's threads can reach, such as a forwarded one, for people who push over SSH.

## Install the plugin

As the service owner, open `/controller` on your Kiroshi service:

1. Choose **Add plugin**, then **Git Identity**, and read what it uses:
   - **The settings of each person,** for their name, emails and public key.
   - **Threads,** to find out which thread another one came from. The plugin asks for T3 Code's record of the thread alone, without the conversation.
   - **The email that a person signs in with,** to know who is who on [your list of operators](#let-agents-register-their-own-threads). Without such a list, the plugin does not ask for it.
   - **Data of the team,** for the names, emails and public keys of the people on that list. Without one, it keeps nothing.
   - **Which thread a message goes to,** to give a new thread its identity before its first message leaves. The plugin never holds a message back, and Kiroshi does not show it the message.
2. Keep **Everywhere it can run**, which is each T3 Code server.
3. To have everyone set it up, choose **Required**. Each person then enters their name, email and SSH public key before they can use T3 Code with Kiroshi.
4. Choose **Add**. The plugin's page then says **One step left** beside each server that needs [the helper](#install-the-helper-on-each-server).

Does your team push over HTTPS? Then turn on **Let people go on without an SSH key** in the plugin's settings on its page. Only owners see this setting.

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

Run these commands as the account that runs T3 Code. The first one takes its lines out of the profile again and deletes the [tokens](#let-agents-register-their-own-threads) that threads were registered with. The plugin's page then asks for the helper:

```sh
KIROSHI_GIT_IDENTITY_STATE_DIR='<state folder>' kiroshi-git-identity uninstall
npm uninstall --global @wyrd-company/kiroshi-plugin-git-identity
```

Then restart T3 Code on the server. When you delete the helper by hand instead, delete the folder `tokens` in the state folder too. In that case, the page goes on saying that nothing is left to do, and [threads commit as the server](#troubleshooting).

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

When your team requires the plugin, Kiroshi asks for your details before T3 Code opens. Otherwise turn the plugin on in **Settings → Plugins** and fill them in there. Nobody else can fill them in for you.

![The setup of Git Identity. At the field for the SSH public key it says: This is your private key. Keep it, and paste the line from the file whose name ends in .pub](https://raw.githubusercontent.com/wyrd-company/kiroshi-plugins/main/packages/git-identity/assets/setup.png)

The plugin looks at what you enter before anything is saved. A private key is refused and stored nowhere. Give the public one: the line in the file whose name ends in `.pub`.

| Setting | Meaning |
| --- | --- |
| Name | The author and committer name. The form starts with the name of your sign-in. |
| Default email | The email to use when no owner or host below matches. The form starts with the email of your sign-in. |
| Email for specific owners or hosts | Optional. An email for a repository owner, such as `acme`, or for a host, such as `gitlab.com`. An owner wins over a host. |
| SSH public key | One OpenSSH public key: the line in the file whose name ends in `.pub`. Git asks SSH to push and pull with the matching key in the SSH agent. [The server's SSH configuration](#what-still-uses-the-servers-own-git-configuration) can make it use another. |

A thread gets your identity once you have a name, an email and an SSH public key. If your team lets you go on without a key, your pushes over SSH use the server's own SSH configuration.

The email follows the remote that a push would go to, not always `origin`. A branch that tracks another local branch has no remote of its own, so the usual ones count: `remote.pushDefault`, then `origin`, then the only remote.

The owner is the first part of the repository's path, such as `acme` in `github.com/acme/app`. On a host that puts something else first, enter an email for the host. In Azure DevOps the owner is the organization, also in its older `https://acme.visualstudio.com/...` addresses.

## Decide which threads get your identity

**Give threads an identity** in **Settings → Plugins → Git Identity** has a choice for people who want to decide for each thread. An owner can set it for everyone.

| Choice | A thread without an identity gets yours |
| --- | --- |
| On thread open, also when nothing is chosen | When you open it or send its first message |
| On thread created | The same. The choice is there for people who made it in an earlier version |
| Manual | When you choose **Use my identity** in the thread details |

### Threads that agents start

Forked and delegated threads take over the identity of the thread they came from, unless [a token gave it](#let-agents-register-their-own-threads). When an agent runs its first command before that has happened, the helper asks T3 Code itself, with the command `t3`, where the thread came from. It does so only when Git would have to stop otherwise.

An agent can also start a thread of its own that came from no other one. Nobody can tell whose it is, so Git refuses to commit there until somebody opens the thread, the agent [registers it with a token](#let-agents-register-their-own-threads), or it takes over the identity of a thread that you name. The last works when the Agent and the threads share one account:

```sh
kiroshi-git-identity copy --from <thread-id>
```

## Let agents register their own threads

[Kynes](https://github.com/wyrd-company/kynes) lets a person, the operator, sign a token that says what an agent may do for them. An agent whose token holds the grant `operator=<handle>` can give its own thread that person's identity, and nobody has to open the thread. This needs the commands `kynes` and `node` on the T3 Code server, and it works when the Agent and the threads share one account.

As the service owner, name the people once. On the plugin's page, add each operator under **People that a Kynes token can name**, with their handle in Kynes and the email that they sign in with. The email of their sign-in counts, and not the one that they enter in their details, so nobody can take somebody else's place. Your list decides, so change it when that email changes. A handle that is there twice, also in other letters, leads to nobody. Each person then enters their details as usual and opens one thread. Whoever has not signed in to Kiroshi since it was updated to 0.7.0 signs out and in once before that, because Kiroshi did not keep that email earlier.

The agent runs this in its thread:

```sh
KYNES_TOKEN='<token>' kiroshi-git-identity register
```

With `--token-file <path>`, it takes the token from a file. The command says as whom the thread commits now and until when, as whom it commits after that, and repeats the rules that the token sets. When it changes nothing, it says why and what to do.

A thread commits as the first of these that it has:

1. **The operator of a token that counts,** whether somebody chose the thread before or after the agent registered it.
2. **The thread's own identity,** once the token has expired or was revoked: the one that somebody chose with **Use my identity**, or that the thread took over from the one it came from. The agent reads that this has happened.
3. **Nobody:** Git stops before it commits or pushes.

- **The identity ends with the token.** Before each command that commits or publishes, the helper asks Kynes whether the token still counts. Once it has expired, or its operator has revoked it, Git stops that command and says as whom the thread commits from the next command on. Once you have taken the operator off your list, Git stops too. Commands that such a command starts, as in a hook or `rebase --exec`, share its check, and none of them goes on as another person halfway.
- **When Kynes does not answer** within ten seconds, or not clearly, Git stops too, and does not commit as anybody else. Try again in a moment.
- **A token comes before a person's choice.** **Use my identity** in a thread with a token does not take effect at once. The button says **Use my identity after the token**, and after a press the row says that you come after the token. A token that grants no operator changes nothing.
- **The newest token counts.** Registering again with a new token renews the identity. A token of another operator takes the place of the one before, which then counts for nothing in this thread, also after the new one ends.
- **A token is for one thread.** Threads that are forked or delegated from it get nothing of it. They take over the identity that the thread has besides the token, if it has one. Otherwise their agent reads how to ask for a narrower token of its own.

![The thread details with the row of Git Identity. It says Ben Ortiz and Token, and is open to show the email, that an SSH key is set, and until when the Kynes token counts](https://raw.githubusercontent.com/wyrd-company/kiroshi-plugins/main/packages/git-identity/assets/token.png)

The row in the thread details says **Token** after the name, and shows the end and who comes after the token when you press it. It changes by itself when the token expires. A revoked token shows until the helper has checked it, at the next commit or push. The token stays on the server, in a file that only its account can read.

All agents on a server share that account, so they can read the tokens of each other's threads. Give each thread a token of its own that grants `operator=<handle>` and nothing else, such as with this, by an agent that holds a wider one:

```sh
KYNES_TOKEN='<token>' kynes attenuate --to 't3-thread:<thread-id>' --keep operator=<handle> --seal
```

## Update from 0.3.0

Your details, your team's settings and what you hid stay as they are. A thread that has an identity keeps it.

As the service owner, go in this order:

1. Update the Kiroshi Controller, then the Kiroshi Agent on every server, to 0.7.0. The page of the plugin's update names each server that has to follow first, and 0.3.0 keeps running until then.
2. Update the plugin.
3. **Teams that push over HTTPS:** right after the update, turn on **Let people go on without an SSH key** on the plugin's page. Until you do, nobody without a key can go on as before. If you require the plugin, they are asked for one before T3 Code opens. If you do not, the row in a thread without an identity says **SSH key missing**, and Git refuses to commit there. Threads that have an identity keep it, also one without a key. The choice of required fields that you made for 0.3.0 no longer counts.
4. Remove `KIROSHI_GIT_IDENTITY_ALLOW_CREATE_TRIGGER` from the Agents. It has no effect any more. A thread gets its identity from the thread that it came from or from the person who opens it, whatever the server allows.
5. Run the [helper's command](#install-the-helper-on-each-server) again on each server when you can. The helper of 0.3.0 keeps working. The new one also helps an agent whose first command is faster than Kiroshi, and finds the identity of threads with very long IDs, which some agents give to the threads that they start.

The text about Git Identity below the sidebar's icons is gone, and so are the heading, the badge and the text buttons in the thread details. The value on each row of the thread list is gone too. You can still filter and group by it.

Versions before 0.3.0 read identities from OpenBao, Vault or an `identities` setting. Nothing of that is taken over, so each person enters their details once.

## Environment variables

| Variable | Set it for | Meaning |
| --- | --- | --- |
| `KIROSHI_GIT_IDENTITY_STATE_DIR` | Agent and threads | State folder. Default `$XDG_STATE_HOME/kiroshi-git-identity`, or `~/.local/state/kiroshi-git-identity`. |
| `KIROSHI_GIT_IDENTITY_GROUP_READABLE` | Agent | `1` lets the folder's group read it, and write into its folder `helper`. |
| `KIROSHI_REAL_GIT` | Threads | Full path of the real `git`. Default: the next one on `PATH`. |

## Troubleshooting

| What you see | What to do |
| --- | --- |
| `'commit' needs a Git identity, and this T3 Code thread … has none yet` | The thread came from no other one that has an identity. Open it in T3 Code, then run the command again. If it still has no identity, the row in the thread details says why. If there is no row, enter your details in **Settings → Plugins → Git Identity**. |
| `SSH key missing`, `Git name missing`, `Git email missing` or `Git identity not entered` in the thread details | Press the row and enter what is missing. A service owner can let people go on without an SSH key. |
| `Git identity not saved` in the thread details | Point at the row. It says whether the server did not answer, its Kiroshi Agent is too old, or the plugin cannot use its folder there. In the last case, the Agent's account has to own the state folder and the folders `threads` and `keys` in it. |
| `this account cannot read …` | Share the state folder, as [above](#when-the-agent-runs-under-another-account). |
| The plugin's page still asks for the command after you ran it | Read what the command said. It has to run with the state folder that the page names. |
| The plugin's page still asks for a restart after you restarted T3 Code | T3 Code does not find the helper. Open T3 Code with this server once. If the step stays, run the command that its text names as the account that runs T3 Code, not as another one, and check that T3 Code itself has `KIROSHI_GIT_IDENTITY_STATE_DIR` when the Agent has it. |
| The plugin's page says **Running, not checked**, or threads get no identity, on a server with a shared state folder | The Agent's account has to own the state folder and the folders `threads` and `keys` in it. Delete those that another account made. |
| Commits use the server's own Git configuration | The helper is gone, such as after somebody deleted it or a version manager changed Node.js, or the agent is [not covered](#which-agents-are-covered). In the thread, `command -v git` prints a path that ends in `shim/git`, and `echo "$T3CODE_THREAD_ID"` prints the thread. If the first does not, run the [helper's command](#install-the-helper-on-each-server) again. |
| Commits by `git subtree`, another add-on command or a hook use the server's own Git configuration | These are [not covered yet](#what-still-uses-the-servers-own-git-configuration). |
| A commit has the thread's name, but another account's signature | The server's configuration [signs commits](#what-still-uses-the-servers-own-git-configuration) with its own key. |
| `the Kynes token that let this thread commit as … does not count any more` | The rest of the sentence says why, mostly that it expired or that its operator revoked it. When the next line says as whom the thread commits from the next command on, run the command again if that is right. Otherwise the agent needs a new one and [registers again](#let-agents-register-their-own-threads), or somebody opens the thread. |
| `the Git identity of this thread changed while a command ran` | Somebody switched the thread, or its token ended, while a command such as `git rebase` ran. Run the command again. |
| `this thread commits as …, and the operator … has other details now` | The person changed their name or email, or your list leads to somebody else. The agent [registers again](#let-agents-register-their-own-threads) with the token that it has. |
| `… is not on the list “People that a Kynes token can name”` | A service owner adds that operator on the plugin's page. The server hears of it when somebody opens a thread there or a new one starts. |
| `Git Identity does not know the details of … yet` | That person enters their details and opens a thread on this server. If they have, they sign out of Kiroshi and in again once, then open a thread. If that does not help, they sign in with another email than the one on the list, or two accounts share it. An email that two accounts share names nobody. |
| `Permission denied (publickey)` on a push or pull | The SSH agent does not hold the identity's key, or the Git host does not accept it. Check from the thread that `ssh-add -L` lists it. An `IdentityAgent` in the server's SSH configuration replaces the agent in the thread's `SSH_AUTH_SOCK`. |
| A push or pull uses another account's SSH key | The server's SSH configuration [names a key or shares a connection](#what-still-uses-the-servers-own-git-configuration) for the host, or the thread's key file is missing from the state folder. Choose **Use my identity** in the thread details to write the file again. |

## Develop

`task git-identity:test` runs the tests. `test/kiroshi.mjs` runs the package in a real Kiroshi Controller and Agent, and updates it from 0.3.0. Its first lines say how. The [technical design](https://github.com/wyrd-company/kiroshi-plugins/blob/main/docs/technical-designs/git-identity.yml) explains how the plugin works.
