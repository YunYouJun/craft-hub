# Getting started

```bash
git clone https://github.com/YunYouJun/craft-hub.git
cd craft-hub
pnpm install
pnpm dev
```

`pnpm dev` starts the browser workbench and local API. Open the URL printed in the terminal.

On macOS, `pnpm build:macos` builds `apps/macos/build/Craft Hub.app` without installing it. Use `pnpm reinstall:macos` to replace and start the installed copy. See the [native host guide](./native-node-runtime.md) for Node selection and recovery.

New projects are untrusted. Add a project, inspect its commands and skills, preview a command, then explicitly trust the project before running it.

The workbench shows this three-step safety guide when no projects are registered. In the macOS desktop app, choose **Help → Replay Getting Started** at any time to review it again without changing projects, trust, or execution state.

The bundled MCP adapter also supports `add_project`, `list_workspaces`, `create_workspace`, and `add_workspace_member`. These tools call the Craft Hub runtime instead of editing state files directly. Adding a project or workspace member never changes project trust, and no project code runs during registration.

Project registration is machine-local. Workspace manifests are portable JSONC files under `~/.craft-hub/workspaces/`, while absolute paths and local bindings remain in the operating-system Craft Hub data directory.

## Link a document space on macOS

Open a project and choose **Document Spaces → Add Folder** to register a Markdown directory under that project. To link an existing space, choose **All Projects**, then **… → Space Settings** on its row. Select a project and a default editor, then save. The row button uses your default. The same menu lets you open the space once in another editor.

- **Built-in Editor** opens the shared Markdown workbench. This is the initial default.
- **Obsidian** opens the space by absolute path. Register the vault with Obsidian first.
- **Yunle CMS** opens the linked project directory. For a space like `pages/posts`, link the site root. With no project selected, CMS receives the space folder.

Install the external desktop apps separately. These settings stay on this Mac. Linking a folder leaves project trust unchanged and does not start a preview.
