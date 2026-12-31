# Side Work

> Select passages in a Paseo chat, terminal, or file preview to spin up a full native right-split side chat with tool-aware context — then merge conclusions back or promote to an isolated git worktree.

**Paseo Plugin Marketplace:** [paseo.sh/plugins/ximendatie/side-work](https://paseo.sh/plugins/ximendatie/side-work) · **Details:** [OVERVIEW.md](OVERVIEW.md) · **中文说明:** [简体中文](#侧边干活-side-work)

![Side Work floating selection toolbar over highlighted chat text](assets/selection-toolbar.png)

![Side Work Collection panel showing three collected excerpts above the composer](assets/collection-panel.png)

## Features

- **Selection Toolbar (Desktop & Web):** Highlight text in any chat, terminal, or file preview to trigger **Side Work**, **Side Ask**, **+ Collect**, **Quote**, or **Copy**.
- **Persistent Collection Panel:** Click **+ Collect** to stage up to 8 unique excerpts per chat without touching the clipboard. Open **Collection · N** above the composer to expand, reorder, filter, copy, quote into your draft, or batch-launch a side chat.
- **Native Right-Split Pane:** Opens Paseo's built-in agent view in the `beside` split pane so tool cards, diffs, permissions, and interactive outputs work natively.
- **Start typing immediately** on desktop and web when opening a side chat from the selection toolbar or Collection. You can remove the quote attachment and use **Shift+Enter** for a new line. **Enter** or the send arrow queues your message until the native chat opens. Unconfirmed drafts stay unsent.
- **Quoted passages** link back to the parent chat. Click a sent quote to locate its source, or use the branch link beside the original passage to reopen the same chat after closing its tab. If an older or unloaded message cannot be located, the plugin opens the parent chat and displays a notice.
- **Parent context** appears in the side header. Expand it for snapshot statistics. Side chats opened from selections inherit up to 24,000 characters of recent history by default. Removing a quote leaves this history intact. Later messages do not sync automatically. Slash commands can also use native Claude Code or Codex forks on supported hosts.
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
- **启动时即可输入**。在桌面端或网页端，从划词浮层或收集箱打开支线后，就能输入正文、移除引用附件。按 **Shift+Enter** 换行，按 **Enter** 或点击发送箭头将消息加入队列，切换到原生聊天后发出。未确认的草稿不会自动发送。
- **选段引用** 可点击定位主任务原文，关闭侧边标签后可从原文旁的支线入口重开同一会话。旧消息缺少定位信息或尚未加载时，插件会返回主任务并提示你。
- **上下文继承** 可在支线顶部查看来源和快照统计。划词创建的支线默认带入最多 24,000 字符的近期记录。取消引用仍保留这份快照，后续消息不会自动同步。支持原生会话导入的宿主可通过斜杠命令尝试克隆 Claude Code 或 Codex 会话。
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
