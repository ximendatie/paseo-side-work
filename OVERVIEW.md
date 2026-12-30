Side Work lets you select a passage in a chat, terminal, or file preview and open a full native Paseo side chat in a right-hand split pane without interrupting or cluttering your main agent session.

## Collection

On desktop or web, highlight text and choose **+ Collect**. Open **Collection · count** above the current chat input to see up to eight unique excerpts. Collecting leaves the clipboard untouched. A full collection asks you to remove an item first.

- Select an excerpt to expand its text, use the arrows to reorder it, or choose the trash icon to remove it. Check individual items or select all.
- **Copy** preserves the selected excerpts. **Quote** appends them to the current draft without sending. **Side Work** and **Side Ask** immediately open a native right split and prefill the selected excerpts into the side composer so you can type and send directly. A successful quote or launch removes only the excerpts used, in the order shown.
- The floating toolbar combines the current selection with all collected excerpts for this chat. Use the collection panel to choose a subset.
- Excerpts are scoped to the host and chat in this window's sessionStorage. They survive a plugin reload when storage is available. With storage disabled they stay in memory only. Closing the window may discard them.

## How it works

When you trigger a side chat from selected text (or multiple excerpts collected into the selection tray) or via `/side-work` and `/side-ask` (with an optional `/btw` alias in settings to avoid colliding with `paseo-sidechat`), the plugin daemon inherits parent context automatically: on Paseo hosts exposing native session import it attempts to clone Claude Code / Codex transcripts with provider-dependent cache reuse, and on Paseo 0.19.2 it smoothly falls back to a configurable 24k tool-aware timeline engine (user/assistant turns, shell exit codes, file reads/edits, search counts, todos, and errors). It opens Paseo's built-in agent view in the `beside` split pane so tool cards, diffs, permissions, and interactive outputs work natively.

Two operating modes are provided:

- **Side Work (`/side-work`):** allows full tool usage and coding in the side pane while reminding the agent to stay scoped to the side task and avoid reverting parent edits.
- **Side Ask (`/side-ask`, optional `/btw`):** asks the agent to keep its work read-only through prompt instructions. The host and provider control actual write permissions.

Every side chat displays a localized composer pill menu with clear exit paths: **Merge Back** extracts the side conclusion into the main chat's composer, **Promote** branches off an isolated git worktree with a semantic `side/<slug>` branch name (with optional auto-archive of the original side chat), and **Archive** closes the side pane and archives the child agent. Configure defaults, fork strategy, context budget, and `/btw` alias in the built-in **Side Work** settings screen.

## Main chat alerts

A successful side reply adds a temporary label to the parent composer for 12 seconds. Select it to open the native side chat without changing the parent draft. Failed and canceled turns do not trigger a completion label.

During `/side-work`, if both chats edit the same file in the same working directory, a warning appears for 30 seconds. It counts each path once per side turn, shows the latest path and takes priority over completion labels. Both alerts can be disabled independently in **Side Work → Main Chat Alerts**.

Only successful `edit` and `write` events reported by Paseo are tracked. Alerts do not block writes or detect arbitrary shell commands or external editors. Use Promote for worktree isolation.

## Requirements and limits

- Requires Paseo 0.19.2 or later.
- Text selection bar works on Paseo Desktop and Web. On iOS and Android, use `/side-work`, `/side-ask`, or Command Center actions.
- Sandboxed HTML previews cannot be read by client selection listeners.
- Side chats in `work` mode share the workspace directory with the parent agent until promoted to an isolated worktree.
