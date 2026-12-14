# Orca Workspace Grid

Keep up to six [Orca](https://orca.dev/) chats side by side across projects and worktrees. You can reply in one pane without losing your draft in another.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/grid-dark.png">
  <img src="docs/grid.png" alt="Three chats about search results, duplicate orders, and a quickstart guide. Each has a different draft reply.">
</picture>

## Install

Workspace Grid is a community plugin for macOS. You'll need Orca 1.4.305 or later and the Orca CLI.

Click **Open in Orca** on the [Workspace Grid plugin page](https://orca.dev/plugins/dongkey777/orca-workspace-grid), or run this command in your terminal.

```sh
orca plugin install dongkey777.workspace-grid --catalog community
```

Grid's Node.js worker runs with your macOS account's permissions. Review [what Grid can access](SECURITY.md) before approving the installation. If you're installing from the terminal, run the approval command Orca prints.

## Your first grid

Click **⊞ Grid** in the status bar or press <kbd>⌘</kbd> <kbd>⌥</kbd> <kbd>G</kbd>. Press the shortcut again to return to your previous workspace. Grid saves your layout automatically.

You'll start with three empty panes. The controls are currently in Korean.

- Click **+** to choose a chat. The button below the first **+** fills empty panes with recent chats, starting with one per project.
- Click the layout icon next to **×** to change the number of panes. Drag a divider to resize them.
- Drag a tab onto another pane to swap chats. Click **×** to close a pane without closing the chat in Orca.

Messages appear as Orca saves them, so you may see a reply in the original chat first. Open that chat to edit the queue, answer questions, or approve tool calls.

<details>
<summary>If Grid stops responding</summary>

In the Grid tab, click the **Source** button (`<>`), then the pen icon to its left. This reloads the editor without restarting Orca. Leave the contents of `Grid.workspace-grid` unchanged.

</details>

<details>
<summary>ZIP installs and upgrades</summary>

Download the plugin ZIP from the [latest release](https://github.com/DongKey777/orca-workspace-grid/releases/latest) and unzip it into a new folder. Run these commands in the folder containing `orca-plugin.json`.

```sh
orca plugin inspect .
orca plugin install .
```

Save your drafts before switching from a ZIP to the community catalog. Orca treats these as separate installations, so layouts and draft backups won't carry over.

If you used live streaming in v0.18.8 or earlier, updating Grid doesn't revoke the old device's access. Go to **Settings → Remote Orca Servers → This computer → Manage** and revoke access for the device you paired with Grid.

</details>

[User guide (Korean)](docs/guide.md) · [Development notes (Korean)](docs/development.md) · [MIT license](LICENSE)
