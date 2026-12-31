# Quick Prompts for Kiroshi

Kiroshi plugin that saves prompts, shares them with your team, and inserts them in the T3 Code message box

Keep the prompts you type again and again in one list. Open it from a button in the message box, find one, and it goes in at your cursor. Nothing is sent until you send it. Some prompts are yours alone, and others belong to everyone on your team.

![The Quick Prompts popup above the message box, with a search field, your own prompts and the team's. The marked prompt shows its text](https://raw.githubusercontent.com/wyrd-company/kiroshi-plugins/main/packages/quick-prompts/assets/popup.png)

## Use it

- **Insert a prompt.** Choose **Quick Prompts** in the message box. Type to search titles and texts, use the arrow keys to move, and press Enter or click a prompt to insert it. The marked prompt shows how its text begins.
- **Insert one in a comment.** When you cite a part of an answer, the window for your comment has the same button.
- **Save a message you sent.** Point at your message and choose **Save as a prompt** under it. It becomes one of your own prompts, with its first words as the title. The button shows only while no prompt has that text.
- **Save what you have typed.** Open **Quick Prompts** and choose the disk at the bottom. Give the prompt a title, and share it if you like. Your message stays where it is.
- **Share a prompt.** Tick **Share with my team** when you add it. Everyone who uses the plugin on the same Kiroshi service can then use it, change it and delete it. A prompt cannot move between your own and the team's list. Add it again in the other one instead.
- **Add, edit and delete prompts.** Choose the gear in the popup, or open **Settings → Plugins → Quick Prompts**. The team's prompts say there who last changed them and when. After you delete a prompt, **Undo** is there until you do something else.

![A message with the button that saves it as a prompt under it](https://raw.githubusercontent.com/wyrd-company/kiroshi-plugins/main/packages/quick-prompts/assets/message.png)

If someone else changes a team prompt while you edit it or are about to delete it, nothing is lost. You see their version first, and then decide.

A prompt saved from a message has its words. An attachment leaves its name, and a citation leaves what you wrote about it.

To hide one of these places for yourself, use the switches under **Where it shows** on the plugin's page in Settings.

![The plugin's page in Settings, with the list of prompts and the name of who last changed each of the team's](https://raw.githubusercontent.com/wyrd-company/kiroshi-plugins/main/packages/quick-prompts/assets/settings.png)

## Install the plugin

You need [Kiroshi](https://github.com/wyrd-company/kiroshi) 0.7.0 or later. As the service owner, open `/controller` on your Kiroshi service, choose **Add plugin** and add **Quick Prompts**. It runs on the Kiroshi Controller only, so your T3 Code servers need nothing for it. [Manage plugins, policies, and layered configuration](https://github.com/wyrd-company/kiroshi/blob/main/docs/user/manage-plugins-and-policies.md) explains the page.

When you update from 0.1.0, everyone's own prompts and the team's stay as they are. Update Kiroshi first.

## Limits and privacy

- A title holds up to 100 characters and a text up to 20,000. A person's own prompts can take up to about 1 MB together, and the team's 4 MB. T3 Code takes comments of up to 8,000 characters.
- Prompts are stored on the Kiroshi Controller, not in Desktop, so you have them on every computer you sign in from. Whoever runs the Controller can read its files, so do not save passwords or keys in a prompt.
- Your team sees your name on the prompts you change, never your email address. If your sign-in provider gives Kiroshi no name, it shows “Someone”.
- A deleted prompt is gone for good once **Undo** has disappeared.

## Develop

`task quick-prompts:test` runs the tests. `test/kiroshi.mjs` updates the package from 0.1.0 in a real Kiroshi Controller from a checkout of Kiroshi, and its first lines say how. The [technical design](https://github.com/wyrd-company/kiroshi-plugins/blob/main/docs/technical-designs/quick-prompts.yml) explains how the plugin works.
