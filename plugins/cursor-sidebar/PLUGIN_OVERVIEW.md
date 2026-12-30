Cursor Sidebar replaces BB's thread list with a port of Cursor's sidebar.
Chats nest under their parent, pinned chats gather in one block, and you group them by project, update, status, environment or not at all.
Agents can set a project's icon from a shell; everything else is for people.

## For agents

### CLI: `bb cursor-sidebar icon`

```
bb cursor-sidebar icon <set <file.png> | glyph <Name|--list> | clear | get> [--project <id|name>]
```

| Subcommand | Does | Output (stdout, plain text) |
|---|---|---|
| `get` | Shows the project's icon | `<project name>: folder (default)`, `glyph <Name> (<colour>)`, `uploaded image`, `emoji <e>`, `monogram <text> (<colour>)` or `unrecognised value "<raw>"` |
| `glyph <Name>` | Sets a built-in glyph, matched case-insensitively | `<project name>: icon set to <Name>.` |
| `glyph --list` | Lists the glyph names, one per line. Needs no project | the names |
| `set <file.png>` | Stores a PNG as the icon. The path is read on the BB server's machine, relative to the caller's working directory | `<project name>: icon set from <absolute path>.` |
| `clear` | Goes back to the folder | `<project name>: icon reset to the folder.` |

- `--project` (or `-p`) takes a project id or a case-insensitive name. Without it the calling thread's project is used. Two projects with the same name are refused; pass the id.
- The PNG must start with the PNG signature, be under 192 KB and at most 1024 px on each side. 64 to 256 px, square, with a transparent background is plenty.
- Errors exit 1 with one line on stderr, for example `No project matches "web".`.
- There is no `--json` option.

```sh
bb cursor-sidebar icon glyph Rocket
bb cursor-sidebar icon set ./icon.png --project "Website Redesign"
bb cursor-sidebar icon get
```

### Agent tools and MCP

None of its own. Through BB's MCP server, the `run` tool can run the CLI above.

### RPC (plugin id `cursor-sidebar`)

The app's own surface; other plugins may call it with `sdk.plugins.callRpc`. Inputs are validated with zod.

| Method | Input | Output |
|---|---|---|
| `listProjectIcons` | `{}` | `{ icons: { projectId, icon }[] }` |
| `setProjectIcon` | `{ projectId, icon: string \| null }`. `icon` is a stored value (up to 200 chars) or a `data:image/png;base64,` URL up to 256 KB | `{ icons }` |
| `iconGlyphs` | `{ names: string[] \| null }` | `{ glyphs: Record<name, element[]> }`, the glyph artwork |
| `sidebarView` | `{}` | `{ view: SidebarView \| null }` |
| `setSidebarView` | `{ view: SidebarView }` | `{ view }` |
| `listThreadOrders` | `{}` | `{ orders: { scope, threadIds, revision }[] }` |
| `reorderThreads` | `{ scope, threadIds, expectedRevision }` | `{ threadIds, revision, applied }`. A stale `expectedRevision` returns `applied: false` and the current order |
| `listThreadSections` | `{}` | `{ sections: { id, name }[] }` |
| `renameThreadSection` | `{ id, name }` | `{ section: { id, name } }` |
| `deleteThreadSection` | `{ id }` | `{ updatedThreadCount }` |
| `setThreadSection` | `{ threadIds (1-500), sectionId \| null }` | `{ updated: string[], failed: string[] }` |
| `setThreadParent` | `{ threadId, parentThreadId \| null }` | `{ threadId, parentThreadId }` |
| `deleteNativeProject` | `{ projectId }` | `{ ok: true }`. Deletes the BB project and its icon |
| `listWorkspaces` | `{ environmentIds (max 100) }` | `{ workspaces: { environmentId, path, name, hostId }[] }` |
| `listWorkspaceTabs` | `{ threadIds (max 100) }` | `{ available, threads: { threadId, workspaceId, workspaceName }[] }`. `available` is false without the Workspaces plugin |
| `transcript` | `{ threadId }` (`thr_...`) | `{ text }`, from `bb thread log <id> --all --format minimal` |
| `primaryHost` | `{}` | `{ hostId \| null }` |
| `cloudHosts` | `{}` | `{ hostIds: string[] }` |

`SidebarView` is `{ groupBy: "workspace" | "updated" | "status" | "environment" | "none", sortConversationsBy: "updated" | "status", sortGroupsBy: "manual" | "updated", sortProjectsBy: "manual" | "status", threadsPerGroup: 5 | 10 | 20 | 50 | null, statusFilter, ageFilter, environmentFilter, projectFilter, prFilter, show: { updated, environment, branch, host, pr, providerIcons, projectIcons } }`. `groupBy: "workspace"` is the Projects grouping.

```ts
await sdk.plugins.callRpc({
  pluginId: "cursor-sidebar",
  method: "listProjectIcons",
  input: {},
  outputSchema: z.object({ icons: z.array(z.object({ projectId: z.string(), icon: z.string() })) }),
});
```

### Realtime channels

`thread-order` (`{ scope }`), `project-icon` (`{ projectId }`), `sidebar-view`, `thread-sections` (`{ id }`) and `cloud-hosts`.

### What it reads from other plugins

- Tasks (`tasks`): `listProjects`, `listAllTasks`, `createProject`.
- Projects (`projects`): `listLeads`, `getMeta`, `listIcons`, `setIcon`, `setLead`, for board rows and their icons. Without Projects there are no board rows.
- Pull Requests (`pull-requests`): `changeRequests` for the pull and merge request marks. Without it the sidebar asks GitHub PR Status (`bb--github-pr-status`) alone.
- BB's git plugin (`bb--git`): `status`, for the row's git facts.
- Workspaces (`workspaces`), when it runs: thread metadata, so a workspace's chats nest under its first chat.
- Opsdesk (`opsdesk`), when it runs: the open decisions and approvals the Inbox lists, and the calls that answer them. Without it the Inbox lists runs and pull requests only.
- GitHub PR Status (`bb--github-pr-status`): `pullRequests` for the pull requests that are ready to merge, and `merge` when you merge one from the Inbox.

### Storage

SQLite in the plugin's data directory: `sidebar_view`, `inbox_auto`, `inbox_answer`, `inbox_open_ask`, `project_icon`, `thread_order`, `thread_order_revision`, `thread_lifecycle` and `project_visibility`. Native projects, pins and folders stay in BB.

## Reference

### Grouping

- **Projects** nests each chat under its project.
- **Updated** groups chats by last activity: Today, Yesterday, Last 7 days, Last 30 days, Older.
- **Status** groups by the strongest status in the group, in this order: Needs your input, Failed, Unread, Working, Idle.
- **Environment** groups by the machine the chat ran on, including chats with none.
- **None** draws one flat list. Pinned chats still come first under **Pinned**, child chats still nest, and the rows follow the chat order.

Every grouping uses the same sections: Pinned first, then the grouping's own headings, then **Chats** for standalone chats. An empty heading is never drawn. Under Projects, a project with no visible chat is hidden, except the one picked in the switcher, which says **No threads**.

The **Projects** block of board rows above the list follows the same rule in every grouping. A board row shows only while its lead or one of the lead's unarchived children passes the current filters (the open chat's family always counts). When no board row is left, the whole block, heading and **+** included, is hidden, and **New project** moves to the list's own controls next to the view menu. Archived board chats still show under Activity's **Archived** shelf.

### Toolbar and headings

One fixed row sits above the list: the project switcher on the left and the view menu on the right. A section heading is a small muted label that folds its block. When a working chat inside a folded or filtered project is out of sight, a small spinner sits on the project folder's corner. Chats under a Projects board count towards the board row, not their repository.

### Rows

A row can show its project icon, a status glyph and a metadata line. When a chat has working child chats, its age becomes a small accent pill with their count. Every row shares one left edge, with icons in one 14 px column. Child chats nest under their parent, one icon-and-gap step per level up to four; the pull request and provider marks sit before the age. The header, the thread list and the footer sit 4 px further in from the sidebar's left edge than BB's own (`--cs-left-extra` in `app.css`).

### The view menu

| Control | What it changes |
| --- | --- |
| **Grouping** | Projects, Updated, Status, Environment or None |
| **Chat order** | Updated or Status |
| **Project order** | Manual, or by worst status then most recent use. Projects grouping only |
| **Group order** | Updated or Default. Every grouping except Projects and None |
| **Threads per group** | 5, 10, 20, 50 or All. 10 by default |
| **Show** | Updated time, model, environment, branch, machine, the machine toggles beside the Inbox, the pull or merge request mark, the Discord channel, provider icons and project icons |
| **Status filter** | Needs your input, Failed, Unread, Working, Idle |
| **Age filter** | Today, Yesterday, Last 7 days, Last 30 days, Older |
| **Environment filter** | Which environments appear, including chats with none |
| **PR / MR filter** | Draft, Open, Merged, Closed, No PR / MR. A row whose request is loading or can't be checked stays visible |
| **Channel filter** | Which Discord channels appear, and runs not from Discord. A run's children follow its channel. Shown once a Discord channel is known |
| **Expand All / Collapse All** | Every section and group |
| **Mark All as Read** | Every loaded chat that is unread |

**Threads per group** bounds every section and the child chats under a parent. **Show N more** reveals the next page. A chat that is working, needs input, is selected or pinned always shows.

A warning mark on the menu button means a view change has not reached the server. The notice inside the menu has a Retry button.

### Project switcher

It reads **All projects**, one project's name, or **N projects**. Click it for every project and **New project…**, which opens BB's Add project dialog. Picking one project narrows every grouping, and under Projects grouping it drops that project's heading. While one project is picked, the menu also offers **Set icon…**.

### Project icons

Open the picker from a project heading's right-click or Actions menu (**Set icon…**), the switcher, or a chat row's right-click menu (**Set project icon…**). It is a port of Cursor's picker, shared with Projects (`@wy3z/bb-suite/project-icon/picker`): search, Cursor's ten colours, Cursor's icon grid with **No icon** first, and an image button to upload or paste a PNG, shrunk to 64 px. Emoji and monogram icons saved by an earlier picker still show, but the picker no longer makes them. Board rows wear the board's own icon from Projects.

The icons also replace BB's folder in the composer: the project label under the prompt box, the project button on the New thread screen and its picker. BB has no project icon field, so these are matched by project name.

### Workers under a project lead

Clicking a worker under a project lead opens it as a tab of the lead, the same way the Projects board does, so the lead's side panel stays. Ctrl or Cmd-click still opens a split. Clicking the lead's own row brings back the lead's tab, and while a worker tab shows, only the worker's row is highlighted (not the lead's or its board row). Without a Projects build that shows lead tabs, worker rows open on their own route. Other top-level chats, and children with no lead above them, open as usual. This uses `@wy3z/bb-suite/thread-tabs`, shared with Projects.

### Mobile

| | Do this |
| --- | --- |
| Open a chat | Tap the row |
| Fold a project | Tap its name |
| Pin a chat | Swipe the row left |
| Archive a chat | Swipe the row right |
| Move a chat or a project | Hold until the row lifts, then drag |
| Open the actions menu | Hold until the row lifts, then let go without moving |
| Reorder a project without dragging | Hold the heading, then pick Move up or Move down. Manual project order only |

A swipe has to travel 72 px to commit. Dropping a lifted chat on the middle of another chat in the same project nests it, and shows a **Make child** label first.

### Workspaces

With the Workspaces plugin running, a workspace's chats nest under its first chat, and that row shows the workspace's name. Top-level chats that share a worktree count as one workspace.

### Inbox

The Inbox is a page in the main window (`/plugins/cursor-sidebar/inbox`). The Inbox button in the sidebar header opens it and shows how many items wait on you.

The list groups items by what they need from you: **Reply** (a run asked something), **Fix** (a run failed while you were away, or your answer did not reach its run), **Approve**, **Merge** (a pull request GitHub PR Status reports as ready to merge, and that is not set to auto-merge or in a merge queue) and **Decide**. A row opens its item. No row acts on its own.

The item page shows the ask, the conversation of the run that is asking, and a dock at the bottom whose buttons follow the item.

| Item | Main button | Other buttons |
|---|---|---|
| A run asks to run a command or change a file | Allow once | Deny, open the thread |
| A run asks one question with up to four options | One button per option | Something else, open the thread |
| A run finished with a question in prose | Reply | Open the thread |
| A run failed | Retry the run | Reply, mark as seen, open the thread |
| Your answer did not reach its run | Send it again | Let it go, open the task |
| An approval | Approve | Decline, already answered, open the thread, open the task |
| A decision | Accept default, or Answer when it has none | Keep the default, already answered, open the thread, open the task |
| A pull request ready to merge | Merge, then confirm the merge method | Dismiss, open the pull request, open the thread |

An approval or a decision shows its whole request and the conversation of the thread on its `Asker:` line. With no asker recorded, or with an Opsdesk that does not send `request` and `askerThreadId`, it shows the task's summary alone. The page scrolls as one, like a chat: the conversation first, then what it needs from you, just above the dock. It opens there; scroll up for older messages.

Already answered, Keep the default, Let it go and Dismiss act on one press and ask for nothing. Enter runs the main button. J and K, or the arrow keys, walk the queue. Esc returns to the list. After you act on an item, the page moves to the next one.

**Auto**, the switch beside the refresh button, takes the first answer for you. It is off until you turn it on, and turning it on also takes what already waits. It picks the first option of every question a run asks, and accepts the default of a decision that names one. The answer says it was picked automatically, so the run does not read it as your approval of anything. These still wait for you: approvals, commands and permissions a run asks for, merges, failed runs, decisions with no default or one that only says to wait for an answer, decisions to ship with a review's findings still open or to accept a serious one, and questions with no options or no room for that note. It runs on the server, so it works with BB closed: questions are answered as they arrive, decisions within a minute. An answer that fails is not sent again and stays in the list. When the task names no asking thread, there is nobody to tell, so the answer is not listed under Fix. A request with the same title is answered three times in a day; the next one waits for you, since a script is probably filing it again. A taste sign-off always waits, also when it is asked as a question or a decision, and so does every question of a run that has one open.

**Auto-answer questions**, in the notice shown while Auto is on, can be turned off so that a run you are working with yourself does not get its questions answered for you. Decisions and approvals are not affected. It starts on.

**Auto-approve requests**, in the notice shown while Auto is on, also approves approvals, including those waiting now. It is off until you turn it on. The approval says that nobody read it and what it does not cover. These still wait: taste sign-offs; titles about credentials, money, posts or messages to people, deleting data or publishing; titles that ask for a pick or a fact instead of a yes; and any approval whose description has the line `Owner words: required`. An approval for one more code review goes through whatever the review is about and however many came before it, even with that line. Shipping with what a review found still open, or accepting a serious finding, waits. An approval task that asks to merge something is approved like any other; pull requests in the Merge group are not touched. The rules read the text (`src/inbox-auto-rules.ts`), so an ask with a vague title can get through.

**Answers**, the last tab, lists the decisions, approvals and questions answered in the last three weeks, by you or by Auto, wherever the answer was given. Each row says who answered and marks an answer that was not what the agent suggested; opening it shows what was asked. The first time, it reads past answers from the tasks; questions are logged from then on. An answer appears within a minute or so. A question another agent answers for you is listed as yours, since BB does not record who answered.

**Answered by Auto**, at the foot of the list, shows what it took in the last day, up to 60 answers. A row opens in place: what was asked, the options with the one Auto picked, and links to the task and the thread.

Opening an item's task shows a **Back to approval** button (or **Back to decision**) at the bottom left of the Tasks page. It returns to that item, and stays until you leave Tasks. BB's own back arrow works too.

On a phone the item page has its own top bar: **Inbox** goes back to the list, and the arrows beside the position walk the queue. The dock spans the screen, and three or more choices stack one per row. The list's tab strip scrolls sideways and leaves out tabs with nothing in them.

The page, the navigation badge and the sidebar's Inbox button read one shared queue, so an answer given on the page changes every count at once.

A decision you answered in a thread stays listed until its task closes. When the thread that asked records your answer on the task, Opsdesk closes it within a minute. The list's refresh button clears the rest, such as an answer another thread recorded: it asks Opsdesk to close every decision whose task carries an agent's record of your answer (`Decided: …`, `Peter's answer, …`, `Owner answer: …`) with nothing from you after it, then says which ones it closed and whether the thread that asked was told. Opening the page and its timed reads close nothing. An Opsdesk without `clearAnsweredDecisions` makes the button a plain refresh.

`demo/build.mjs` builds `demo/dist/inbox-demo.html`, the same page in a stand-in window with made-up data, for design review outside BB.

### Navigation

The plugin adds two sidebar navigation layouts, **Cursor** (`cursor-sidebar/cursor`) and **Compact** (`cursor-sidebar/compact`). BB uses the first one a plugin adds unless you have picked one, so the sidebar uses Cursor after install. Cursor lists the destinations as rows. Compact draws no rows. In both, Search and every other destination but New thread sit behind a **Plugins** button in the footer. On the desktop app, where BB draws its own controls in the title bar, the header row holds Find and the Inbox button on the rows' grid. In the browser it holds the Inbox button beside BB's back/forward, and Find sits above the list.

### Requirements

BB 0.49 or newer, with plugin SDK 0.6.132 or newer. No account or external service.

---

Not affiliated with, endorsed by or sponsored by Anysphere, Inc. Cursor is a trademark of Anysphere, Inc.
