# Quick Prompts for Kiroshi

Kiroshi plugin that saves prompts, shares them with your team, and inserts them in the T3 Code message box

Keep the prompts you type again and again in one list. Open it from a button in the message box, find one, and it goes in at your cursor. Nothing is sent until you send it. Some prompts are yours alone, and others belong to everyone on your team.

![The Quick prompts popup above the message box, with a search field, two prompts under Mine and two under Team](https://raw.githubusercontent.com/wyrd-company/kiroshi-plugins/main/packages/quick-prompts/assets/popup.png)

## Use it

- **Insert a prompt.** Choose the **Quick prompts** button in the message box. Type to search titles and texts, use the arrow keys to move, and press Enter or click a prompt to insert it.
- **Save what you have typed.** Write a message, open **Quick prompts** and choose **Save message as prompt**. Your message stays where it is.
- **Add, edit and delete prompts.** Choose **Manage prompts** in the popup, or open **Settings → Plugins** in T3 Code Desktop. When you delete a prompt, **Undo** appears until you do something else there.
- **Share a prompt.** When you add it, choose **Everyone on my team**. Every user of the plugin on the same Kiroshi service can then use it, change it and delete it, and sees who last changed it and when. A prompt cannot move between your own and the team's list. Add it again in the other one instead.

If someone else changes a team prompt while you edit it or are about to delete it, nothing is lost. You see their version first, and then decide.

## Prerequisites

- [Kiroshi](https://github.com/wyrd-company/kiroshi) 0.3.2 or later. The plugin runs on the Kiroshi Controller only, so your T3 Code servers need nothing for it.

## Install the plugin

As the service owner, open `/controller` on your Kiroshi service:

1. Stage and trust `@wyrd-company/kiroshi-plugin-quick-prompts`.
2. Add it to a policy, and bind the policy to the Controller.

[Manage plugins, policies, and layered configuration](https://github.com/wyrd-company/kiroshi/blob/main/docs/user/manage-plugins-and-policies.md) explains both steps. Each user then turns the plugin on in **Settings → Plugins** and approves its four permissions: reading and saving their own prompts, and reading and changing the team's.

## Limits and privacy

- A title holds up to 100 characters and a text up to 20,000. A user's own prompts can take up to about 1 MB together, and the team's 4 MB.
- Prompts are stored on the Kiroshi Controller, not in Desktop, so you have them on every computer you sign in from. Whoever runs the Controller can read its files, so do not save passwords or keys in a prompt.
- Your team sees your name on the prompts you change, never your email address. If your sign-in provider gives Kiroshi no name, it shows “Someone”.
- A deleted prompt is gone for good once **Undo** has disappeared.

## Develop

`task quick-prompts:test` runs the tests. The [technical design](https://github.com/wyrd-company/kiroshi-plugins/blob/main/docs/technical-designs/quick-prompts.yml) explains how the plugin works.
