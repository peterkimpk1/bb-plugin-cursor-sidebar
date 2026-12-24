// Synthetic Inbox items for the demo: one of every kind the dock answers.
import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import type { AutoPick } from "../src/inbox-auto";
import type { InboxAnswer } from "../src/inbox-answers";
import type { Ask } from "../src/inbox-model";
import type { MergeReady } from "../src/merge-ready";
import type { DecisionRow } from "../src/server";
import type { WaitingItem } from "../src/waiting";

const NOW = Date.parse("2026-12-19T15:00:00Z");
export const DEMO_NOW = NOW;
const MINUTE = 60_000;

function thread(id: string, title: string, minutesAgo: number, overrides: Partial<PluginSidebarThread> = {}): PluginSidebarThread {
  return {
    id, projectId: "proj-orchard", title, titleFallback: null, displayTitle: title,
    parentThreadId: null, lifecycleOwnerThreadId: null, parentNotifications: "auto",
    sourceThreadId: null, sectionId: null, originKind: null, originPluginId: null,
    providerId: "agent-a", status: "idle", runtimeStatus: "idle", queuedWork: "none",
    hasPendingInteraction: false,
    activity: { workflows: 0, backgroundAgents: 0, backgroundCommands: 0, planMode: 0 },
    indicator: "none", indicatorLabel: null, isUnread: false, isPinned: false,
    pinnedAt: null, pinSortKey: null, isArchived: false, archivedAt: null,
    href: `/threads/${id}`, isHidden: false,
    environment: { id: `env-${id}`, name: id, branchName: null, path: null, isWorktree: true, providerId: null, workspaceDisplayKind: null },
    host: { id: "host-mini", name: "Mac mini" },
    createdAt: NOW - 600 * MINUTE, updatedAt: NOW - minutesAgo * MINUTE, lastReadAt: null, latestAttentionAt: NOW - minutesAgo * MINUTE,
    ...overrides,
  } as PluginSidebarThread;
}

function row(key: string, title: string, overrides: Partial<DecisionRow> = {}): DecisionRow {
  return {
    taskId: `id-${key}`, key, title, kind: "decision", summary: "", request: "", askerThreadId: null, defaultPick: null, dueDate: null,
    isOverdue: false, hasDefaulted: false, parentKey: null, parentTitle: null,
    ...overrides,
  };
}

const publish = thread("thr_publish", "Publish the usage tracker 0.2 release", 4, {
  hasPendingInteraction: true, indicator: "waiting-for-input",
  environment: { id: "env-publish", name: "release", branchName: "release/usage-tracker-0.2", path: null, isWorktree: true, providerId: null, workspaceDisplayKind: null },
});
const exportSheet = thread("thr_export", "Count sheet export", 21, {
  hasPendingInteraction: true, indicator: "waiting-for-input", providerId: "agent-b", projectId: "proj-ledger",
  environment: { id: "env-export", name: "export", branchName: "feat/count-sheet-export", path: null, isWorktree: true, providerId: null, workspaceDisplayKind: null },
});
const toolbar = thread("thr_toolbar", "Tidy the restock toolbar", 47, { indicator: "waiting-for-input", projectId: "proj-ledger" });
const outbox = thread("thr_outbox", "Move answer delivery to the outbox", 95, {
  isUnread: true, indicator: "unread-error", providerId: "agent-b",
  environment: { id: "env-outbox", name: "outbox", branchName: "fix/answer-outbox", path: null, isWorktree: true, providerId: null, workspaceDisplayKind: null },
});
const inboxPage = thread("thr_inbox", "Inbox page: list, item and dock", 12, {
  environment: { id: "env-inbox", name: "inbox", branchName: "feat/inbox-panel", path: null, isWorktree: true, providerId: null, workspaceDisplayKind: null },
});

const merge: MergeReady = {
  environmentId: "env-inbox", thread: inboxPage, number: 212, title: "Inbox page: list, item and dock",
  url: "https://example.com/acme/suite/pull/212", baseRefName: "main", headRefName: "feat/inbox-panel",
  checks: "14 of 14 checks passed", review: "Approved", updatedAt: NOW - 12 * MINUTE,
};

export const DEMO_ITEMS: WaitingItem[] = [
  { kind: "reply", id: "thread:thr_publish", thread: publish },
  { kind: "reply", id: "thread:thr_export", thread: exportSheet },
  { kind: "reply", id: "thread:thr_toolbar", thread: toolbar },
  {
    kind: "fix", id: "answer:id-OPS-388", source: "answer", projectId: "proj-ledger",
    answer: { taskId: "id-OPS-388", key: "OPS-388", title: "Keep review reads 4 to 8 on the toolbar layer?", answer: "Keep reads 4 to 8 and finish qualifying the layer.", outcome: "asker-gone", threadId: "thr_layer", detail: null },
  },
  { kind: "fix", id: "thread:thr_outbox", source: "run", thread: outbox },
  {
    kind: "approve", id: "task:id-OPS-314", projectId: "proj-ledger",
    row: row("OPS-314", "Confirm the year-end count: sites, staff and time", {
      kind: "approval", dueDate: "2026-12-11", isOverdue: true, askerThreadId: "thr_count",
      summary: "The year-end count needs three sites, six counters and a four-hour freeze on receiving. Approving books the staff and sends the freeze notice to each site lead.",
      parentKey: "OPS-300", parentTitle: "Year-end inventory close",
    }),
  },
  { kind: "merge", id: "merge:env-inbox", thread: inboxPage, request: merge },
  {
    kind: "decide", id: "task:id-OPS-401", projectId: "proj-ledger",
    row: row("OPS-401", "Should Set up units save an item that has no category or location?", {
      dueDate: "2026-12-24", defaultPick: "Show the reason up front and send the item to Edit.",
      summary: "Today the save fails without saying why. Either block it with the reason shown, or let it through and flag the item for cleanup later.",
    }),
  },
  {
    kind: "decide", id: "task:id-OPS-402", projectId: "proj-ledger",
    row: row("OPS-402", "Keep Restock as the details pane’s main button once units are set up?", {
      dueDate: "2026-12-24", defaultPick: "Keep Restock as the pane’s main button once the units are set up.",
    }),
  },
  {
    kind: "decide", id: "task:id-OPS-407", projectId: "proj-orchard",
    row: row("OPS-407", "Per seat, or one flat price per team?", { summary: "Pricing page copy is blocked on this. There is no default: the launch waits for a pick." }),
  },
];

export const DEMO_PROJECTS: Record<string, string> = { "proj-orchard": "orchard", "proj-ledger": "ledger" };

export const DEMO_ASKS: Record<string, Ask> = {
  thr_publish: {
    kind: "approval", id: "int-publish", subject: "Run a command", detail: "npm publish --access public", answerable: true,
    reason: "Publishing needs the network, which this run does not have by default.",
  },
  thr_export: {
    kind: "question", id: "int-export",
    questions: [
      {
        id: "format", prompt: "Which format should the count sheet export use?", allowFreeText: true, multiSelect: false,
        options: [
          { label: "CSV", value: "csv", description: "Opens anywhere; no formulas" },
          { label: "XLSX", value: "xlsx", description: "Keeps the totals row as formulas" },
          { label: "Both", value: "both", description: "Two buttons on the export menu" },
        ],
      },
    ],
  },
};

export const DEMO_AUTO_PICKS: AutoPick[] = [
  { at: DEMO_NOW - 12 * 60_000, title: "Tidy the restock toolbar", answer: "Keep one row", threadId: "thr_restock", taskKey: null, asked: { kind: "questions", questions: [{ prompt: "The toolbar wraps on small screens. How should it fit?", options: [{ label: "Keep one row", description: "Moves the last two buttons into a menu." }, { label: "Let it wrap", description: "Two rows on a phone, nothing hidden." }, { label: "Icons only", description: null }] }] } },
  { at: DEMO_NOW - 95 * 60_000, title: "Round counts to whole units?", answer: "Yes, round down", threadId: "thr_count", taskKey: "OPS-398", asked: { kind: "task", request: "**What changed:** two sites count in half cases, so totals end in .5.\n\n- Rounding down keeps the sheet in step with the system\n- Rounding up would overstate stock by about 40 units\n\n**What I need:** a yes to round every count down." } },
  { at: DEMO_NOW - 4 * 60 * 60_000, title: "Seat pricing copy", answer: "Short version", threadId: "thr_restock", taskKey: null, asked: null },
];

export const DEMO_ANSWERS: InboxAnswer[] = [
  { id: "a1", at: DEMO_NOW - 95 * 60_000, by: "auto", kind: "decision", title: "Round counts to whole units?", answer: "Yes, round down", suggested: "Yes, round down", followed: true, threadId: "thr_count", taskKey: "OPS-398", asked: { kind: "task", request: "Two sites count in half cases, so totals end in .5." } },
  {
    id: "a2", at: DEMO_NOW - 3 * 60 * 60_000, by: "owner", kind: "question", title: "Tidy the restock toolbar", answer: "Let it wrap", suggested: "Keep one row", followed: false, threadId: "thr_restock", taskKey: null,
    asked: { kind: "questions", questions: [{ prompt: "The toolbar wraps on small screens. How should it fit?", options: [{ label: "Keep one row", description: "Moves the last two buttons into a menu.", picked: false }, { label: "Let it wrap", description: "Two rows on a phone, nothing hidden.", picked: true }] }] },
  },
  { id: "a3", at: DEMO_NOW - 26 * 60 * 60_000, by: "owner", kind: "approval", title: "One more review of the count sheet?", answer: "Approved", suggested: "Approve", followed: true, threadId: "thr_count", taskKey: "OPS-391", asked: { kind: "task", request: "The last review found a real bug, now fixed." } },
  { id: "a4", at: DEMO_NOW - 50 * 60 * 60_000, by: "owner", kind: "approval", title: "Dashboard per site, sign off on the look?", answer: "Declined. Needs notes for each site", suggested: "Approve", followed: false, threadId: null, taskKey: "OPS-377", asked: { kind: "task", request: "Three screens, one per site." } },
];

export const DEMO_CHAT: Record<string, { who: "you" | "agent"; text: string }[]> = {
  thr_count: [
    { who: "you", text: "Plan the year-end count for all three sites." },
    { who: "agent", text: "The North site can only close receiving before noon, so the freeze runs 8 to 12 everywhere. Six counters cover it with one spare." },
    { who: "agent", text: "Staff and notices are drafted. I need your approval before I book anyone or tell the site leads." },
  ],
  thr_publish: [
    { who: "you", text: "Cut the usage tracker 0.2 release once the popover fix is in." },
    { who: "agent", text: "The popover fix is merged and the changelog is written. All 58 tests pass on the release branch." },
    { who: "agent", text: "The package is built and the tag is pushed. Publishing to the registry is the last step, and it needs your go-ahead." },
  ],
  thr_export: [
    { who: "you", text: "Add an export to the count sheet." },
    { who: "agent", text: "The sheet has a totals row that is a formula today. CSV would flatten it to a number; XLSX can keep it." },
    { who: "agent", text: "Which format should the export use?" },
  ],
  thr_toolbar: [
    { who: "you", text: "Tidy the restock toolbar." },
    { who: "agent", text: "I moved Restock to the left and grouped the two filters. Print is now behind the overflow menu. Should Print stay visible instead?" },
  ],
  thr_outbox: [
    { who: "you", text: "Move answer delivery to the outbox table." },
    { who: "agent", text: "The migration is written and the delivery worker reads from the outbox." },
    { who: "agent", text: "The run stopped: the test database refused the connection three times in a row." },
  ],
  thr_inbox: [
    { who: "you", text: "Move the decisions inbox out of the sidebar into its own page." },
    { who: "agent", text: "The Inbox is a page now: a list, an item page and a dock that follows the item. All checks pass and the review is approved." },
  ],
};
