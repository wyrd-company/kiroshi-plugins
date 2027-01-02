---
git-identity: minor
---

When an agent registers its thread with a Kynes token, the thread commits as the token's operator, also when somebody chose **Use my identity** there before or chooses it later. What a person chose, or what the thread took over from the one it came from, counts again once the token expires or is revoked, and Git tells the agent so. While Kynes does not answer, a thread with a token commits as nobody. The thread details say until when the token counts and who comes after it, and change by themselves when it expires. **Use my identity** says **after the token** in such a thread. A new token of another operator now takes the place of the one before instead of being refused. Forked and delegated threads take over what the thread has besides its token. Run the helper's command again on each server that agents register threads on.
