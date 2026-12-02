---
name: kx-host-controls
description: Operate the local KosmoX desktop host. Use for workbench Screens, session references, panes, terminals and host settings through osd, or for inspecting and operating a specific native desktop window through the computer tool.
---

# Operate the host

Choose the surface that owns the action. The desktop's pane layout and runtime session references are available through `osd`. Scientific files can usually be read directly in the workspace. Use the installed browser skill for page navigation and the native `computer` tool for an app that requires window interaction.

## Workbench controls

1. Resolve the target from the user's pasted reference or from `osd screen ls`. Search a conversation by its words with `osd session find <words>`. Identify its folder and ID before acting.
2. Read the current state. Use `osd session show <id> --last 2`, `osd session status <id>` or `osd term read <id>` as appropriate.
3. For the requested layout action use `osd screen new --sessions 2`, `osd screen add <screen-id> --new`, `osd screen show <screen-id>` or `osd screen close <screen-id>`. Closing a Screen keeps its conversations. Use `osd screen ls` to verify the change.
4. When the user explicitly requests delivering a message to a known destination, use `osd session send <id> "<message>" --wait` or the corresponding `osd term send`. A plain terminal executes the submitted text as a command. Read the destination first and honor the host's scope, settings and rate limits.
5. Inspect settings with `osd settings`. For a requested change, use the host's settings mechanism and report the returned outcome. For example, `osd settings set remote.terminal=on --reason "<reason>"` lets the desktop present its own decision.

## Native desktop window

List the available apps and windows. Observe the selected window's accessibility state, act on one current element, and inspect the resulting state. Use a writable control for text and a click or supported accessibility action for buttons. A fresh screenshot can locate a canvas item when the tree has no usable element. After focus changes, navigation or a stale-element error, resolve the window and element again. Keep the original app and window identity throughout the operation. Report the effect as unverified if it cannot be observed.

Return the target ID, verified state and project-relative paths for files created in this project. If the action contributes to an existing Work, pass that evidence to the project's run record. Changing a pane or opening an app does not by itself create a scientific Run.
