# Git Identity for Kiroshi

Kiroshi plugin that gives T3 Code threads their user's Git author, email, and SSH key

Choose who you are once, in **Settings → Plugins** in T3 Code Desktop. Threads you open on a paired T3 Code server then commit with that name and email, and push with that SSH key. Coding agents run plain `git`, and nothing is set up for each person on each server. Two agents, OpenCode and Grok Build, are [not covered yet](#which-agents-are-covered).

![The identity picker in Settings → Plugins, listing two identities with their emails and SSH key](https://raw.githubusercontent.com/wyrd-company/kiroshi-plugins/main/packages/git-identity/assets/picker.png)

## How it works

- The Kiroshi Controller holds the catalog of identities, in OpenBao, Vault or Kiroshi settings. An identity is public information: a name, a default email, emails for particular repository owners or hosts, and an SSH public key.
- When you open a thread, or when it is created if the server allows that, the Kiroshi Agent beside the T3 Code server saves your identity for that thread in a file.
- A small `git` shim on the server reads that file. In a T3 Code thread, commands that write commits or publish them use the thread's identity, and stop with instructions if it has none. Other commands, and Git outside a thread, run unchanged.

Private SSH keys never leave your SSH agent.

### What still uses the server's own Git configuration

- **Pushes and pulls over HTTPS.** They log in with the credentials that Git on the server finds, such as its credential helper. Only the author and committer are the thread's. Use SSH remotes if the login must be the user's too.
- **SSH, when the identity has no SSH public key.** Pushes and pulls then use the server's own keys. The picker shows which identities have a key.
- **The rest of the server's SSH configuration.** Git asks SSH for the identity's key, but SSH still reads the server's configuration. If that names a key or certificate for the host (`IdentityFile`, `CertificateFile`), SSH can log in with it instead, even when the identity's key is available. If the thread's key file is missing, SSH can try the server's default keys. The push then goes out as the server's account. If the configuration shares connections (`ControlMaster`), a push can reuse an open one and goes out as whoever opened it, which can be another thread's user. Leave these settings out for hosts that threads push to.
- **`git fetch` and annotated tags.** The thread's identity is for commits, pushes and pulls. `git fetch` connects with the server's own SSH configuration, and `git tag -a` names the server's account as the tagger.
- **Commit signing.** The identity's SSH key is for pushing and pulling only. If the server's configuration signs commits (`commit.gpgSign`), Git signs them with the key set there (`user.signingKey`), even when it belongs to another account. The commit then has the thread's name and someone else's signature. Turn signing off for threads if that is not what you want.
- **Add-on commands**, such as `git subtree`, and **hooks of commands that need no identity**, such as a `post-checkout` hook. Git runs them in a way that goes around the shim, so commits they make get the server's name, without a warning ([issue](https://github.com/wyrd-company/kiroshi-plugins/issues/6)). Hooks of `git commit` and other commands that need an identity do get the thread's name.

### Which agents are covered

The shim finds the thread by the `T3CODE_THREAD_ID` variable, which T3 Code sets for the commands an agent runs. T3 Code 0.1.17 does that for some agents only:

| Agent | Git runs as |
| --- | --- |
| Claude Code, Codex, Antigravity, Kiro, Muse Code, Pi, fx, ACP agents, and T3 Code's own terminals | The thread's identity. |
| OpenCode and Grok Build | The server's own Git configuration, without a warning ([issue](https://github.com/wyrd-company/kiroshi-plugins/issues/7)). |

To check an agent, ask it to run `echo "$T3CODE_THREAD_ID"` in a thread. If that prints nothing, the thread is not covered.

## Prerequisites

- [Kiroshi](https://github.com/wyrd-company/kiroshi) 0.2.0 or later, with a Kiroshi Agent for each T3 Code server.
- Bash and Git on each server, and Node.js 26.14 or later with npm to install the shim.
- An SSH agent that the server's threads can reach, such as a forwarded one, if identities carry an SSH key.

## Install the plugin

As the service owner, open `/controller` on your Kiroshi service:

1. Stage and trust `@wyrd-company/kiroshi-plugin-git-identity`.
2. Add it to a policy, and bind the policy to the Controller and to each Agent.

[Manage plugins, policies, and layered configuration](https://github.com/wyrd-company/kiroshi/blob/main/docs/user/manage-plugins-and-policies.md) explains both steps. Each user then turns the plugin on in **Settings → Plugins** and approves its two permissions: reading its own settings, and calling its own operations on the Controller.

## Install the shim

Do this on each T3 Code server. Install the package, then start T3 Code with the package's `shim` folder first on its `PATH`:

```sh
npm install --global @wyrd-company/kiroshi-plugin-git-identity
export PATH="$(npm root --global)/@wyrd-company/kiroshi-plugin-git-identity/shim:$PATH"
```

Set `PATH` where the T3 Code server gets its environment, such as its service unit. A login shell that puts other folders first can hide the shim, so check from a thread that `command -v git` prints the shim's path.

### When the Agent runs under another account

By default the Agent and the threads share one account and one folder, `~/.local/state/kiroshi-git-identity`, that only this account can read. If the Agent runs in a container or under a service account:

1. Create a group and put both accounts in it. For an Agent in a Docker container, that is `--group-add <group ID>`.
2. Create a folder that the Agent's account owns, with that group and mode `2750`. The Agent can then write there, threads can only read, and new files keep the group. For an Agent with user ID `10001`, as in the Kiroshi container image:

   ```sh
   sudo install -d -o 10001 -g <group> -m 2750 /srv/kiroshi-git-identity
   ```

3. Mount the folder at the same path for both, and set `KIROSHI_GIT_IDENTITY_STATE_DIR` to that path for both.
4. Set `KIROSHI_GIT_IDENTITY_GROUP_READABLE=1` for the Agent. Without it, the Agent closes the folder to the group.

## Provide the identities

### From OpenBao or Vault

Store one KV version 2 secret for each identity. The secret's name is the identity's ID:

```sh
bao kv put -mount=secret git/identities/ana - <<'JSON'
{
  "name": "Ana Lee",
  "defaultEmail": "ana@example.com",
  "emailOverrides": { "acme": "ana@acme.example" },
  "sshPublicKey": "ssh-ed25519 AAAA... ana@laptop"
}
JSON
```

Then set these variables for the Controller and restart it. It needs nothing else installed:

```sh
KIROSHI_GIT_IDENTITY_BAO_PATH=git/identities
BAO_ADDR=https://bao.example.com:8200
BAO_TOKEN=<token>
```

- If the identities are not in the mount `secret`, set `KIROSHI_GIT_IDENTITY_BAO_MOUNT` too.
- `BAO_ADDR` can also be a Unix socket, such as `unix:///run/openbao/bao.sock`. Leave out the token if the socket adds one itself, as an OpenBao Agent can.
- If the Controller already has `KIROSHI_VAULT_*` variables for its own OpenBao connection, the plugin uses [some of them](#the-openbao-connection) too. It cannot see settings in Kiroshi's `config.yml`.

The token needs a policy like this one:

```hcl
path "secret/metadata/git/identities" { capabilities = ["list"] }
path "secret/metadata/git/identities/" { capabilities = ["list"] }
path "secret/data/git/identities/*" { capabilities = ["read"] }
```

### From Kiroshi settings

Without `KIROSHI_GIT_IDENTITY_BAO_PATH`, the catalog is the plugin's `identities` setting. Publish it in the team base to give everyone the same list. If the team base has none, each user can add their own identities in **Settings → Plugins**.

### Fields

| Field | Meaning |
| --- | --- |
| `id` | Up to 64 lowercase letters, digits, `.`, `_` or `-`, starting with a letter or digit. In OpenBao and Vault, this is the secret's name. |
| `name` | The author and committer name. |
| `defaultEmail` | The email to use when no override matches. |
| `emailOverrides` | Optional. Emails by repository owner or by host, in lowercase. An owner wins over a host. |
| `sshPublicKey` | Optional. One OpenSSH public key line. Git asks SSH to push and pull with the matching key in the SSH agent. [The server's SSH configuration](#what-still-uses-the-servers-own-git-configuration) can make it use another. |

The email follows the remote that a push would go to, not always `origin`. A branch that tracks another local branch has no remote of its own, so the usual ones count: `remote.pushDefault`, then `origin`, then the only remote.

The owner is the first part of the repository's path, such as `acme` in `github.com/acme/app`. On a host that puts something else first, use an override for the host. In Azure DevOps the owner is the organization, also in its older `https://acme.visualstudio.com/...` addresses.

## Choose when threads get an identity

**Automatic thread binding** in **Settings → Plugins** has three choices:

| Choice | A thread gets your identity |
| --- | --- |
| `on-thread-open`, also when not set | When you open it in Desktop. |
| `on-thread-created` | As soon as it is created, on servers that allow it. On others, when you open it. |
| `manual` | When you choose **Use my identity** in the thread details card. |

A server cannot tell whose new thread it is. Allow `on-thread-created` only on a server that one person uses, by setting `KIROSHI_GIT_IDENTITY_ALLOW_CREATE_TRIGGER=1` for its Agent. Remove that setting before you pair anyone else with the server, or a new thread can get the wrong person's identity. `KIROSHI_GIT_IDENTITY_CREATE_TRIGGER_IDENTITY` does not prevent that, because two people's own catalogs can use the same ID.

If you set `KIROSHI_GIT_IDENTITY_CREATE_TRIGGER_IDENTITY`, `on-thread-created` works only for that identity. While you have another one selected, new threads on that server get none, not even when you open them. Choose **Use my identity** in the thread, or switch to `on-thread-open`.

A thread keeps the identity it has. **Switch to mine** in its details card changes it, and **Use my identity** also picks up changes made to your identity in the catalog.

### Threads that agents start

A thread that another thread started may never be opened in Desktop. It can take its parent's identity, when threads can write to the state folder:

```sh
kiroshi-git-identity copy --from <parent-thread-id>
```

## Environment variables

| Variable | Set it for | Meaning |
| --- | --- | --- |
| `KIROSHI_GIT_IDENTITY_BAO_PATH` | Controller | Path of the identities in OpenBao or Vault. Turns that catalog on. |
| `KIROSHI_GIT_IDENTITY_BAO_MOUNT` | Controller | KV version 2 mount. Default `KIROSHI_VAULT_MOUNT`, or `secret`. |
| `KIROSHI_GIT_IDENTITY_STATE_DIR` | Agent and threads | State folder. Default `$XDG_STATE_HOME/kiroshi-git-identity`, or `~/.local/state/kiroshi-git-identity`. |
| `KIROSHI_GIT_IDENTITY_GROUP_READABLE` | Agent | `1` lets the folder's group read it. |
| `KIROSHI_GIT_IDENTITY_ALLOW_CREATE_TRIGGER` | Agent | `1` allows binding threads as they are created. |
| `KIROSHI_GIT_IDENTITY_CREATE_TRIGGER_IDENTITY` | Agent | The only identity ID that may be bound that way. Threads of a user who selected another one [stay without an identity](#choose-when-threads-get-an-identity). |
| `KIROSHI_REAL_GIT` | Threads | Full path of the real `git`. Default: the next one on `PATH`. |

### The OpenBao connection

The plugin logs in with a token, or uses a Unix socket that logs in for it. If Kiroshi itself logs in another way, such as with AppRole, Kubernetes or a client certificate, set `BAO_TOKEN` for the plugin.

It uses the first variable that is set in each row, and ignores Kiroshi's other `KIROSHI_VAULT_*` variables:

| Setting | Variables |
| --- | --- |
| Address | `KIROSHI_VAULT_ADDRESS`, `BAO_ADDR`, `VAULT_ADDR` |
| Token | `KIROSHI_VAULT_AUTH_TOKEN`, the file that `KIROSHI_VAULT_AUTH_TOKEN_FILE` names, `BAO_TOKEN`, `VAULT_TOKEN`. None of them if `KIROSHI_VAULT_AUTH_MODE` is `none` |
| Mount | `KIROSHI_GIT_IDENTITY_BAO_MOUNT`, `KIROSHI_VAULT_MOUNT`. The mount must be KV version 2 |
| Namespace | `KIROSHI_VAULT_NAMESPACE`, `BAO_NAMESPACE`, `VAULT_NAMESPACE` |
| CA certificate file | `KIROSHI_VAULT_CA_CERT`, `BAO_CACERT`, `VAULT_CACERT` |

It reads the token file for every request, so a renewed token needs no restart.

## Troubleshooting

| What you see | What to do |
| --- | --- |
| `'commit' needs a Git identity, and this T3 Code thread … has none yet` | Choose **Use my identity** in the thread details card, then run the command again. An agent's first command can run before the thread is bound. |
| `this account cannot read …` | Share the state folder, as [above](#when-the-agent-runs-under-another-account). |
| Commits use the server's own Git configuration | The shim is not first on `PATH` in the thread, or the agent is [not covered](#which-agents-are-covered). Check `command -v git` and `echo "$T3CODE_THREAD_ID"`. |
| Commits by `git subtree`, another add-on command or a hook use the server's own Git configuration | These are [not covered yet](#what-still-uses-the-servers-own-git-configuration). |
| A commit has the thread's name, but another account's signature | The server's configuration [signs commits](#what-still-uses-the-servers-own-git-configuration) with its own key. |
| `Permission denied (publickey)` on a push or pull | The SSH agent does not hold the identity's key, or the Git host does not accept it. Check from the thread that `ssh-add -L` lists it. An `IdentityAgent` in the server's SSH configuration replaces the agent in the thread's `SSH_AUTH_SOCK`. |
| A push or pull uses another account's SSH key | The server's SSH configuration [names a key or shares a connection](#what-still-uses-the-servers-own-git-configuration) for the host, or the thread's key file is missing from the state folder. Choose **Use my identity** in the thread details card to write the file again. |
| `Server offline` in the thread details card | The server's Kiroshi Agent is not connected. Threads that already have an identity keep working. |
