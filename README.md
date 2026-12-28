# Side Work

> Select passages in a Paseo chat, terminal, or file preview to spin up a full native right-split side chat with tool-aware context — then merge conclusions back or promote to an isolated git worktree.

**Paseo Plugin Marketplace:** [paseo.sh/plugins/ximendatie/side-work](https://paseo.sh/plugins/ximendatie/side-work) · **Details:** [OVERVIEW.md](OVERVIEW.md) · **中文说明:** [简体中文](#侧边干活-side-work)

![Side Work floating selection toolbar over highlighted chat text](assets/selection-toolbar.png)

![Side Work Collection panel showing three collected excerpts above the composer](assets/collection-panel.png)

## Features

- **Selection Toolbar (Desktop & Web):** Highlight text in any chat, terminal, or file preview to trigger **Side Work**, **Side Ask**, **+ Collect**, **Quote**, or **Copy**.
- **Persistent Collection Panel:** Click **+ Collect** to stage up to 8 unique excerpts per chat without touching the clipboard. Open **Collection · N** above the composer to expand, reorder, filter, copy, quote into your draft, or batch-launch a side chat.
- **Native Right-Split Pane:** Opens Paseo's built-in agent view in the `beside` split pane so tool cards, diffs, permissions, and interactive outputs work natively.
- **Context Inheritance:** Attempts native Claude Code / Codex session forking on hosts that support session import, and smoothly falls back to a configurable 24k tool-aware timeline engine (messages, shell exit codes, file reads/edits, search results, todos, and errors).
- **Two Modes:**
  - **Side Work (`/side-work`):** Full coding and tool usage scoped to the side task.
  - **Side Ask (`/side-ask`, optional `/btw`):** Read-only follow-up prompt without interrupting the main agent.
- **Clear Exit Paths:** Every side chat mounts a composer pill menu for **Merge Back** (summarize conclusions into the parent composer), **Promote** (branch off an isolated `side/<slug>` git worktree), and **Archive**.
- **Main Chat Alerts:** Shows a 12-second completion indicator when a side reply finishes and a 30-second warning when both chats edit the same file (independently configurable in **Settings → Side Work**).

## Install

Requires **Paseo 0.19.2 or later**. Review the source before allowing plugin code to run.

### From the Paseo Plugin Marketplace

```sh
paseo plugin add ximendatie/side-work
```

### From GitHub

```sh
paseo plugin add git:ximendatie/paseo-side-work
```

Allow **Side Work** on your device when prompted. The UI follows Paseo's language setting and supports **English** and **Simplified Chinese**.

## Commands

| Command | Description |
| --- | --- |
| `/side-work [instructions]` | Open a native right-split Side Work chat with parent context |
| `/side-ask <question>` | Open a read-only Side Ask chat without interrupting the main chat |
| `/btw <question>` | Optional alias for `/side-ask` (disabled by default in **Settings → Side Work**) |
| `/merge-back` | Summarize the current side chat and insert into the parent composer |

All actions are also available in the **Command Center** (recommended on iOS and Android). See [OVERVIEW.md](OVERVIEW.md) for full details, storage scope, and known limits.

---

## 侧边干活 (Side Work)

在 Paseo 的对话、终端或文件预览中划选任意内容，直接在右侧原生分屏开启全功能的侧边聊天继续干活或只读快问，不打断也不污染主会话。

**插件市场页：** [paseo.sh/plugins/ximendatie/side-work](https://paseo.sh/plugins/ximendatie/side-work) · **完整说明：** [OVERVIEW.zh-CN.md](OVERVIEW.zh-CN.md)

### 核心能力

- **划词浮层（桌面端 & Web）：** 划选任意文字即可一键发起 **侧边干活**、**只读快问**、**+ 收集**、**引用** 或 **复制**。
- **常驻收集箱：** 点 **+ 收集** 可在当前会话暂存最多 8 段不重复片段（不占用剪贴板）。点击输入框上方的 **收集箱 · N**，可展开全文、排序、勾选、批量复制、追加引用或打包发给侧边聊。
- **原生右侧分屏：** 直接调用 Paseo 原生分屏（`beside`）承载内置聊天视图，完整保留工具卡片、Diff、权限审批与交互组件。
- **上下文继承：** 支持原生会话导入的宿主机优先尝试 Claude Code / Codex 真 Fork，在 Paseo 0.19.2 上平滑降级到 24k 工具感知 Timeline 引擎（含命令退出码、文件读写、搜索、待办与报错摘要）。
- **可控收口与提醒：** 侧边聊内置 **Merge Back**（回填结论到主会话输入框）、**Promote**（升格至 `side/<slug>` 独立 Git Worktree）与 **归档关闭**；主会话支持侧边回复完成提示与同文件编辑冲突提醒。

### 安装

需要 **Paseo 0.19.2 及以上版本**：

```sh
# 从 Paseo 插件市场安装
paseo plugin add ximendatie/side-work

# 或直接从 GitHub 安装
paseo plugin add git:ximendatie/paseo-side-work
```

安装后在设备端信任 **Side Work** 即可使用。界面跟随 Paseo 语言设置，自动适配英文与简体中文。

---

## Development

Requires Node.js 22.18+ and npm. Paseo provides the runtime libraries.

```sh
npm ci --ignore-scripts
npm run typecheck
npm test
```

To test locally against a running Paseo daemon:

```sh
paseo plugin add /path/to/paseo-side-work
paseo plugin logs side-work
```

## License

MIT
