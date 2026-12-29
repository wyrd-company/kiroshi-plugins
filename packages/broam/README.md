# Broam for Kiroshi

Kiroshi plugin that shows and divides each AI provider's weekly allowance in T3 Code through [Broam](https://github.com/wyrd-company/broam), and groups and filters the thread list by budget and type of work.

## What it adds to T3 Code

- **Budget page.** Opened from the pie-chart icon in T3 Code's sidebar icon row. Shows each provider's weekly pool, even pace, forecast, short limits and reserve, lets people divide the week by dragging edges or typing numbers, previews what each change opens or closes before saving, manages budgets and what they cover (environments, projects and thread groups), sets limits by type of work, toggles whether a budget lends unused share, lists held threads (including what each says it needs once asked), ready work, resets to claim, overrides, usage by person and joined environments, and offers Undo while Broam allows it.
- **Thread details.** Shown inside a thread's details card. Displays the thread's budget, type of work, and weekly usage with in-place label editing; shows why a thread is blocked or held and when it reopens; and lets a person continue a held thread with another provider (naming the model before pressing), ask what the agent needs, or grant and withdraw overrides.
- **Thread list fields.** Adds **Budget** (shown on each thread row, plus grouping and filtering in T3 Code's filter menu) and **Type of work** (grouping and filtering).

The backend runs on the Kiroshi Controller only and forwards each action to Broam over one signed connection (`wyrd.broam.service`), holding no budget rules of its own.

## Prerequisites

- [Kiroshi](https://github.com/wyrd-company/kiroshi) 0.6.0 or later (frontend contract 1.3 and backend contract 1.5 for signed controller-only connections).
- A running [Broam](https://github.com/wyrd-company/broam) service configured with your Kiroshi Controller's address.

## Install and connect

As a Kiroshi service owner:

1. Add `@wyrd-company/kiroshi-plugin-broam` in Kiroshi (from npm, or from your GitHub Packages organization source when testing a preview), trust the version, and bind it to the Controller.
2. Open the plugin's page in **Settings → Plugins** and enter Broam's base address for the **Broam** connection. No credential is required because Kiroshi signs each call with its service signing key.

Each user turns the plugin on in **Settings → Plugins** and approves its required permission (`connection.call:wyrd.broam.service`).

## Develop

- `task broam:build` regenerates `src/frontend.mjs` from the modular sources under `src/frontend/`.
- `task broam:lint` checks that `src/frontend.mjs` matches the source modules.
- `task broam:test` runs the backend, thread field, component, and Chromium browser tests.
