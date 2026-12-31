# Bookmarks for Kiroshi

Kiroshi plugin that keeps links with a T3 Code thread, for everyone who works in it and for its coding agents

A thread produces links that matter later: a project board, a brief, a preview, a test report. Bookmarks keeps them with the thread, so nobody has to look for them in the conversation. They belong to the thread and not to a person. Everyone who can open it sees the same list, and a change shows in every open window without a reload.

![The Bookmarks surface in T3 Code's side panel, with a pinned link apart from the others](https://raw.githubusercontent.com/wyrd-company/kiroshi-plugins/main/packages/bookmarks/assets/panel.png)

## Use it

- **See all links.** Open the side panel, and choose **Bookmarks** under **Open a surface**, or press **K** there. A press on a link opens it where T3 Code opens links.
- **Add a link.** Choose **Add a link** at the end of the list. Without a name, the link shows its address. An address that is already there keeps its one entry and gets the name you gave.
- **Pin a link.** Point at it and choose the pin. A pinned link also stands in the thread details, which are always in view.
- **Copy, edit or remove a link.** Point at it and choose the three dots. Removing takes the link away for everyone in the thread.
- **Add the links of an answer.** Point at the answer and choose the bookmark with a plus under it. The button shows only while the answer has a link that is not on the list.

![An answer with links and the button under it that bookmarks them, beside the thread details with a pinned link](https://raw.githubusercontent.com/wyrd-company/kiroshi-plugins/main/packages/bookmarks/assets/answer.png)

Any `http` or `https` address can be a bookmark, also that of an issue or a pull request.

To hide one of these places for yourself, right-click the thread details, or open **Settings → Plugins → Bookmarks**.

## What coding agents can do

Agents in Codex, Claude Code and the other programs that T3 Code runs have these tools in their own thread. There is nothing to set up for them.

| Tool | What it does |
| --- | --- |
| `bookmarks_add` | Bookmarks a link with a title. It can also pin the link and give it the icon of a board, a document or a site. For a link that is already there, it changes these |
| `bookmarks_list` | Lists the thread's bookmarks |
| `bookmarks_pin` | Pins a bookmark to the thread details, or takes the pin away |
| `bookmarks_remove` | Removes a bookmark, for everyone in the thread |

To have an agent use them, ask for it: “Bookmark the preview and pin it.”

## Install the plugin

You need [Kiroshi](https://github.com/wyrd-company/kiroshi) 0.7.0 or later. As the service owner, open `/controller` on your Kiroshi service, choose **Add plugin** and add **Bookmarks**. Leave it on for everywhere it can run: people use it through the Controller, and the coding agents on a T3 Code server through the Kiroshi Agent there. [Manage plugins, policies, and layered configuration](https://github.com/wyrd-company/kiroshi/blob/main/docs/user/manage-plugins-and-policies.md) explains the page. The plugin has no settings.

## Limits and privacy

- A thread holds up to 64 KB of bookmarks, which is several hundred links. A name holds up to 200 characters and an address up to 4,000.
- Bookmarks are stored on the Kiroshi Controller, with the thread they belong to. Whoever can open the thread sees them, and whoever runs the Controller can read its files, so do not bookmark an address that holds a password or a token.
- When two people change the same link at the same moment, the later change stays. Changes to different links never affect each other.

## Develop

`task bookmarks:test` runs the tests. `test/kiroshi.mjs` runs the package in a real Kiroshi Controller and Agent from a checkout of Kiroshi, and its first lines say how. The [technical design](https://github.com/wyrd-company/kiroshi-plugins/blob/main/docs/technical-designs/bookmarks.yml) explains how the plugin works.
