import assert from "node:assert/strict";
import { test } from "node:test";
import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import type { DecisionRow, UndeliveredAnswer } from "./server";
import { findThreads } from "./find";
import {
  NOT_FROM_DISCORD_KEY,
  channelFilterOptions,
  channelOfThread,
  channelFilterPatch,
  coerceSidebarView,
  filterOrdinaryThreads,
} from "./sidebar-view";
import { rankTasks, taskQueryOf, type TaskCandidate } from "./task-match";
import { createTaskSearch } from "./task-search";
import { CLOUD_MACHINE_KEY, keptMachineFocus, machineOfThread, sameTallies, tallyMachines } from "./machine";
import { compactModelName, hasWorkRunning, modelParts } from "./thread-run";
import { shownKind, waitingCounts, waitingItems } from "./waiting";

function thread(id: string, updatedAt: number, overrides: Partial<PluginSidebarThread> = {}): PluginSidebarThread {
  return {
    id, projectId: "proj", title: id, titleFallback: null, displayTitle: id,
    parentThreadId: null, lifecycleOwnerThreadId: null, parentNotifications: "auto",
    sourceThreadId: null, sectionId: null, originKind: null, originPluginId: null,
    providerId: "claude-code", status: "idle", runtimeStatus: "idle", queuedWork: "none",
    hasPendingInteraction: false,
    activity: { workflows: 0, backgroundAgents: 0, backgroundCommands: 0, planMode: 0 },
    indicator: "none", indicatorLabel: null, isUnread: false, isPinned: false,
    pinnedAt: null, pinSortKey: null, isArchived: false, archivedAt: null,
    href: `/threads/${id}`, isHidden: false, environment: null, host: null,
    createdAt: 0, updatedAt, lastReadAt: null, latestAttentionAt: 0,
    ...overrides,
  };
}

function decision(key: string, overrides: Partial<DecisionRow> = {}): DecisionRow {
  return {
    taskId: `id-${key}`, key, title: `Decide ${key}`, kind: "decision", summary: "", request: "", askerThreadId: null,
    defaultPick: "Ship it", dueDate: null, isOverdue: false, hasDefaulted: false,
    parentKey: null, parentTitle: null,
    ...overrides,
  };
}

function lost(key: string): UndeliveredAnswer {
  return { taskId: `id-${key}`, key, title: key, answer: "yes", outcome: "failed", threadId: "thr_a", detail: null };
}

function task(key: string, title: string, status: TaskCandidate["status"] = "todo", updatedAt = "2026-12-01"): TaskCandidate {
  return { id: key, key, title, status, updatedAt };
}

// The Inbox lists what waits on you by the action it needs, costliest first.

test("the Inbox orders replies, fixes, approvals, then decisions", () => {
  const items = waitingItems(
    [
      thread("asks-late", 300, { hasPendingInteraction: true }),
      thread("asks-early", 100, { indicator: "waiting-for-input" }),
      thread("failed", 200, { isUnread: true, indicator: "unread-error" }),
      thread("quiet", 400),
      thread("archived-asking", 500, { hasPendingInteraction: true, isArchived: true }),
    ],
    [
      {
        projectId: "p",
        rows: [decision("NM-2"), decision("NM-1", { kind: "approval" })],
        undelivered: [lost("NM-3")],
      },
    ],
  );
  assert.deepEqual(
    items.map((item) => [item.kind, item.id]),
    [
      // The run that has waited longest is answered first.
      ["reply", "thread:asks-early"],
      ["reply", "thread:asks-late"],
      // A lost answer comes before a failed run.
      ["fix", "answer:id-NM-3"],
      ["fix", "thread:failed"],
      ["approve", "task:id-NM-1"],
      ["decide", "task:id-NM-2"],
    ],
  );
});

test("decisions run overdue, then by due date, then undated, then defaulted", () => {
  const items = waitingItems(
    [],
    [
      {
        projectId: "p",
        rows: [
          decision("NM-5", { hasDefaulted: true, isOverdue: true, dueDate: "2026-12-01" }),
          decision("NM-4"),
          decision("NM-3", { dueDate: "2026-12-20" }),
          decision("NM-2", { dueDate: "2026-12-18" }),
          decision("NM-1", { isOverdue: true, dueDate: "2026-12-10" }),
        ],
        undelivered: [],
      },
    ],
  );
  assert.deepEqual(
    items.map((item) => (item.kind === "decide" ? item.row.key : item.id)),
    ["NM-1", "NM-2", "NM-3", "NM-4", "NM-5"],
  );
  const counts = waitingCounts(items);
  assert.equal(counts.decide, 5);
  // A decision that went ahead with its default is not overdue any more.
  assert.equal(counts.overdue, 1);
});

test("a picked filter that empties out falls back to everything", () => {
  const counts = waitingCounts(waitingItems([thread("a", 1, { hasPendingInteraction: true })], []));
  assert.equal(shownKind("reply", counts), "reply");
  assert.equal(shownKind("decide", counts), null);
  assert.equal(shownKind(null, counts), null);
});

// Find reaches tasks by key, slice code, epic letters or title words.

test("a task key lands on that task first, then a slice that starts with the code", () => {
  const query = taskQueryOf(" fv-42 ")!;
  assert.deepEqual(query, { kind: "code", code: "FV-42" });
  const ranked = rankTasks(
    [
      task("NM-1", "Mentions FV-42 in passing"),
      task("NM-2", "FV-42: Attribute forks", "done"),
      task("NM-3", "Unrelated, only the description matched"),
      task("FV-42", "A task whose key is the code"),
    ],
    query,
  );
  assert.deepEqual(ranked.map((row) => row.key), ["FV-42", "NM-2", "NM-1"]);
});

test("epic letters list the epic, then its open slices, then finished ones", () => {
  const query = taskQueryOf("FV")!;
  assert.deepEqual(query, { kind: "epic", letters: "FV" });
  const ranked = rankTasks(
    [
      task("NM-10", "FV-1: Done slice", "done", "2026-12-14"),
      task("NM-11", "FV-2 - Open slice", "in_progress", "2026-12-01"),
      task("NM-12", "FV: Factory views in BB", "in_progress"),
      task("NM-13", "Acceptance: FV - Factory views", "backlog"),
      task("NM-14", "FVX-3: Another epic"),
      task("NM-15", "Uses fvwm"),
    ],
    query,
  );
  assert.deepEqual(ranked.map((row) => row.key), ["NM-12", "NM-11", "NM-10", "NM-13"]);
});

/**
 * A Tasks plugin with one project of 600 tasks whose descriptions mention the
 * epic, then the epic and a slice last in board order. Its search works like
 * the real one: every term, case-insensitive, over title, description and key;
 * listTasks stops at its limit.
 */
function fakeTasks() {
  const rows = [
    ...Array.from({ length: 600 }, (_, index) => ({
      key: `NM-${index + 1}`, title: `Chore ${index + 1}`, description: "Follows up FV and FV: work",
    })),
    { key: "NM-900", title: "FV: Factory views in BB", description: "" },
    { key: "NM-901", title: "FV-2: Inbox filters", description: "" },
  ].map((row, index) => ({
    ...row, id: row.key, projectId: "p1", status: "todo", updatedAt: `2026-12-${String((index % 28) + 1).padStart(2, "0")}`,
  }));
  const matching = (search: string) => {
    const terms = search.toLowerCase().split(/\s+/).filter(Boolean);
    return rows.filter((row) => terms.every((term) => `${row.title}\n${row.description}\n${row.key}`.toLowerCase().includes(term)));
  };
  const answer = (method: string, input: { search: string; limit?: number }) => {
    switch (method) {
      case "listProjects":
        return { projects: [{ id: "p1", prefix: "NM", name: "npi-manager" }] };
      case "listAllTasks":
        return { tasks: matching(input.search) };
      case "listTasks":
        return { tasks: matching(input.search).slice(0, input.limit ?? 100), nextCursor: "next" };
      case "listTaskThreads":
        return { taskThreads: [] };
      default:
        throw new Error(`unexpected ${method}`);
    }
  };
  return {
    plugins: {
      callRpc: async ({ method, input, outputSchema }: { method: string; input: never; outputSchema: { parse(value: unknown): unknown } }) =>
        outputSchema.parse(answer(method, input)),
    },
  } as unknown as Parameters<typeof createTaskSearch>[0];
}

test("epic letters find the epic even when hundreds of descriptions mention it first", async () => {
  const found = await createTaskSearch(fakeTasks()).find("fv");
  assert.equal(found.available, true);
  assert.deepEqual(found.tasks.map((row) => row.key), ["NM-900", "NM-901"]);
});

test("words match task titles, never descriptions alone, and too short a query asks nothing", () => {
  assert.equal(taskQueryOf("a"), null);
  const ranked = rankTasks(
    [task("NM-1", "Show Discord traces in the sidebar"), task("NM-2", "Discord bot setup")],
    taskQueryOf("discord sidebar")!,
  );
  assert.deepEqual(ranked.map((row) => row.key), ["NM-1"]);
});

test("Find matches codes across punctuation and lists what needs you first", () => {
  const found = findThreads(
    [
      thread("old", 1, { title: "OPUS-DISCORD-FV47: Jev auto-routing" }),
      thread("asking", 2, { title: "FV-47 follow-up", hasPendingInteraction: true }),
      thread("other", 3, { title: "Unrelated" }),
      thread("gone", 4, { title: "FV47 archived", isArchived: true }),
    ],
    "fv47",
    (row) => [row.title],
  );
  assert.deepEqual(found.threads.map((row) => row.id), ["asking", "old"]);
  assert.equal(found.more, 0);
});

// A view saved by the earlier fork keeps its model line and its branch choice.

test("a view saved by the fork keeps the model line and leaves the branch off", () => {
  const view = coerceSidebarView({
    groupBy: "workspace",
    sortConversationsBy: "updated",
    sortGroupsBy: "manual",
    sortProjectsBy: "manual",
    statusFilter: ["input", "failed", "working", "unread", "idle"],
    environmentFilter: null,
    show: { updated: true, environment: true, model: true, host: true, pr: true, discord: false },
  });
  assert.equal(view.show.model, true);
  assert.equal(view.show.branch, false);
  assert.equal(view.show.discord, false);
  // A view from upstream, with no model flag, keeps its branch and gains the model line.
  const upstream = coerceSidebarView({ show: { branch: true } });
  assert.equal(upstream.show.branch, true);
  assert.equal(upstream.show.model, true);
});

// Every family's model reads variant first, and the row knows whose it is.
test("models read variant first and name their family", () => {
  assert.equal(compactModelName("Gemini 4 Neon (High)"), "Neon 4 High");
  assert.equal(compactModelName("gemini-4-neon-high"), "Neon 4 High");
  assert.equal(compactModelName("Gemini 2.5 Flash"), "Flash 2.5");
  assert.equal(compactModelName("claude-opus-5-5"), "Opus 5.5");
  assert.equal(compactModelName("GPT-6.2-Sol"), "Sol 6.2");
  const run = (model: string, modelLabel: string, reasoningLevel: string | null) => ({
    threadId: "t", model, modelLabel, reasoningLevel, turnStartedAt: null,
  });
  assert.deepEqual(modelParts(run("gemini-4-neon-high", "Neon 4 High", "medium")), { name: "Neon 4 High", level: "medium", family: "gemini" });
  assert.deepEqual(modelParts(run("claude-opus-5-5", "Opus 5.5", "default")), { name: "Opus 5.5", level: null, family: "claude" });
  assert.deepEqual(modelParts(run("gpt-6.2-sol", "Sol 6.2", "high")), { name: "Sol 6.2", level: "high", family: "gpt" });
  assert.equal(modelParts(run("kimi-k3", "kimi-k3", null))?.family, null);
});

// The channel filter keeps a Discord channel's runs with their children.
test("the channel filter keeps a channel's runs and every descendant, and waits on unknown ones", () => {
  const now = Date.now();
  const discord = "discord-notifications";
  const threads = [
    thread("astra-run", now, { originPluginId: discord }),
    thread("astra-child", now, { parentThreadId: "astra-run" }),
    // Spawned by the child into another project: still the run's work.
    thread("astra-grandchild", now, { parentThreadId: "astra-child", projectId: "other" }),
    thread("desk", now),
    // A Discord run whose channel has not come back yet, like an archived one.
    thread("pending-run", now, { originPluginId: discord }),
  ];
  const channels = new Map([["astra-run", "astra"]]);
  const byId = new Map(threads.map((row) => [row.id, row]));
  const channelOf = (row: PluginSidebarThread) =>
    channelOfThread(row, (id) => channels.get(id), (id) => byId.get(id), discord);
  const shown = (channelFilter: string[] | null) =>
    filterOrdinaryThreads(threads, { ...coerceSidebarView(null), channelFilter }, { now, channelOf, bypass: () => false }).map((row) => row.id);
  assert.deepEqual(shown(null), ["astra-run", "astra-child", "astra-grandchild", "desk", "pending-run"]);
  assert.deepEqual(shown(["astra"]), ["astra-run", "astra-child", "astra-grandchild", "pending-run"]);
  assert.deepEqual(shown([NOT_FROM_DISCORD_KEY]), ["desk", "pending-run"]);
  assert.equal(channelOf(byId.get("astra-grandchild")!), "astra");
  // A parent outside the loaded rows is unknown, not "Not from Discord".
  assert.equal(channelOf(thread("orphan", now, { parentThreadId: "unloaded" })), undefined);

  // An archived child of a live run: its own rows hold only the child, so the
  // walk goes on through the live rows to the run's channel.
  const archived = [thread("archived-child", now, { parentThreadId: "astra-run" })];
  const archivedById = new Map(archived.map((row) => [row.id, row]));
  const archivedChannel = (row: PluginSidebarThread) =>
    channelOfThread(row, (id) => channels.get(id), (id) => archivedById.get(id) ?? byId.get(id), discord);
  const shownArchived = (channelFilter: string[]) =>
    filterOrdinaryThreads(archived, { ...coerceSidebarView(null), channelFilter }, { now, channelOf: archivedChannel, bypass: () => false }).map((row) => row.id);
  assert.deepEqual(shownArchived(["astra"]), ["archived-child"]);
  assert.deepEqual(shownArchived([NOT_FROM_DISCORD_KEY]), []);

  const options = channelFilterOptions(["claudia", "astra", "astra"], ["gone"]);
  assert.deepEqual(options.map((option) => option.label), ["#astra", "#claudia", "#gone", "Not from Discord"]);
  const keys = options.map((option) => option.id);
  const view = coerceSidebarView(null);
  assert.deepEqual(channelFilterPatch(view, "astra", keys, false), { channelFilter: ["claudia", "gone", NOT_FROM_DISCORD_KEY] });
  assert.deepEqual(channelFilterPatch({ ...view, channelFilter: ["claudia", "gone", NOT_FROM_DISCORD_KEY] }, "astra", keys, true), { channelFilter: null });
  assert.equal(coerceSidebarView({ channelFilter: ["astra"] }).channelFilter?.join(), "astra");
  assert.equal(coerceSidebarView({}).channelFilter, null);
});

// The machine toggles: one per machine, in a fixed order, counting working threads.
test("machine tallies group threads by host, keep the cloud as one, and hold a fixed order", () => {
  const now = Date.now();
  const mini = { id: "host-mini", name: "Peter’s Mac Mini" };
  const laptop = { id: "host-mbp", name: "Peter’s MacBook Pro" };
  const box = { id: "host-box", name: "build-box" };
  const threads = [
    thread("on-laptop", now, { host: laptop, status: "active" } as Partial<PluginSidebarThread>),
    thread("in-cloud-a", now, { host: { id: "orb-1", name: "orb one" } }),
    thread("on-box", now, { host: box }),
    thread("on-mini-idle", now, { host: mini }),
    thread("on-mini-running", now, { host: mini, indicator: "runtime" }),
    thread("in-cloud-b", now, { host: { id: "orb-2", name: "orb two" }, indicator: "runtime" }),
    thread("no-host", now),
  ];
  const cloud = new Set(["orb-1", "orb-2"]);
  const working = (row: PluginSidebarThread) => row.indicator === "runtime" || (row as { status?: string }).status === "active";
  const tallies = tallyMachines(threads, working, cloud);
  assert.deepEqual(
    tallies.map((tally) => [tally.key, tally.name, tally.kind, tally.working]),
    [
      ["host-mini", "Mac Mini", "mini", 1],
      ["host-mbp", "MacBook Pro", "laptop", 1],
      ["host-box", "build-box", null, 0],
      [CLOUD_MACHINE_KEY, "Cloud", "cloud", 1],
    ],
  );
  assert.equal(machineOfThread(threads[6]!, cloud), null);
  assert.ok(sameTallies(tallies, tallyMachines([...threads].reverse(), working, cloud)));
  assert.ok(!sameTallies(tallies, tallyMachines(threads.slice(1), working, cloud)));
  // A focus lasts only while its toggle is drawn: two or more machines, its own among them.
  assert.equal(keptMachineFocus("host-mini", tallies), "host-mini");
  assert.equal(keptMachineFocus("host-gone", tallies), null);
  assert.equal(keptMachineFocus("host-mini", tallies.slice(0, 1)), null);
  assert.equal(keptMachineFocus(null, tallies), null);
  // Show > Machine toggles: on for a view saved before the switch existed, off once turned off.
  assert.equal(coerceSidebarView({ show: { host: true } }).show.machineToggles, true);
  assert.equal(coerceSidebarView({ show: { machineToggles: false } }).show.machineToggles, false);
});

// The toggles' number follows the rows' spinner, except on a thread waiting for the user.
test("a machine counts turns and leftover background work, not queued or waiting threads", () => {
  const host = { id: "host-mbp", name: "MacBook Pro" };
  const none = { workflows: 0, backgroundAgents: 0, backgroundCommands: 0, planMode: 0 };
  const row = (id: string, overrides: Record<string, unknown>) =>
    thread(id, 0, { host, ...overrides } as Partial<PluginSidebarThread>);
  const counted = [
    row("turn", { status: "active" }),
    row("starting", { status: "starting" }),
    row("command-after-turn", { activity: { ...none, backgroundCommands: 1 } }),
    row("agent-after-turn", { activity: { ...none, backgroundAgents: 1 } }),
    row("turn-with-command", { status: "active", activity: { ...none, backgroundCommands: 2 } }),
  ];
  const left = [
    row("idle", {}),
    row("queued", { queuedWork: "waiting" }),
    row("draft", { indicator: "draft" }),
    row("failed", { status: "error", indicator: "unread-error" }),
    row("waiting", { hasPendingInteraction: true, status: "active", activity: { ...none, backgroundCommands: 1 } }),
  ];
  assert.deepEqual([...counted, ...left].filter(hasWorkRunning).map((item) => item.id), counted.map((item) => item.id));
  assert.equal(tallyMachines([...counted, ...left], hasWorkRunning, null)[0]?.working, counted.length);
});
