Side Work lets you select a passage in a chat, terminal, or file preview and open a full native Paseo side chat in a right-hand split pane without interrupting or cluttering your main agent session.

## Follow a branch

On desktop and web, choose **Side Ask** or **Side Work** from the selection toolbar or Collection. While the agent starts, you can type in the right pane and remove the quote attachment. Press **Shift+Enter** for a new line. Press **Enter** or click the send arrow to queue the message for delivery when Paseo’s native chat opens. Without confirmation, your text stays in the draft.

The header shows the parent chat. Expand the context details to see when the snapshot was taken and how many messages and tool calls it includes. Removing the attachment leaves the snapshot intact, so the passage may still appear in recent history. Later parent messages do not sync automatically.

Click the quote in a sent message to find the original passage in the parent chat. After closing the side tab, use the branch link beside that passage to reopen the same conversation. Older chats may lack a precise location. If the passage cannot be found, for example because Paseo has not loaded that part of the conversation, Side Work opens the parent chat and displays a notice.

## Collection

On desktop or web, highlight text and choose **+ Collect**. Open **Collection · count** above the current chat input to see up to eight unique excerpts. Collecting leaves the clipboard untouched. A full collection asks you to remove an item first.

- Select an excerpt to expand its text, use the arrows to reorder it, or choose the trash icon to remove it. Check individual items or select all.
- **Copy** keeps all excerpts. **Quote** appends text to the current draft. **Side Work** and **Side Ask** attach the selected excerpts to a new side chat. The collection removes only the excerpts successfully inserted or attached.
- The floating toolbar combines the current selection with all collected excerpts for this chat. Use the collection panel to choose a subset.
- Excerpts are scoped to the host and chat in this window's sessionStorage. They survive a plugin reload when storage is available. With storage disabled they stay in memory only. Closing the window may discard them.

## How it works

For selections and collections, Side Work reads up to 120 recent parent timeline entries by default and keeps up to 24,000 characters of messages, tool summaries, todos and errors. With `/side-work`, `/side-ask` or the optional `/btw` alias, hosts supporting native session import can also attempt a Claude Code or Codex fork according to your settings. Chat uses Paseo’s native agent view with tool cards, diffs, permissions and interactive outputs.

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
