---
git-identity: minor
---

Let an agent give its own thread the Git identity of the person who signed its [Kynes](https://github.com/wyrd-company/kynes) token. The agent runs `kiroshi-git-identity register`, and nobody has to open the thread. A service owner names the operators once, each with the email that they sign in with. The identity ends when the token expires or is revoked, or when an owner takes the operator off the list, which the helper checks before each command that commits or publishes. A token never replaces an identity that a person chose, but it does replace the record of an agent's own bot. It counts for its own thread alone. The row in the thread details says **Token** after the name. On a server without the command `kynes`, nothing changes. Run the helper's command again on each server that agents register threads on.
