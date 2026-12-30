import assert from "node:assert/strict";
import { test } from "node:test";
import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import type { GitHubStatusRow } from "./change-requests";
import { dockFor, dockQuestion, firstAsk, inboxRoutePath, itemLine, neighbourOf, parseInboxRoute, sweepNotices, toAsk } from "./inbox-model";
import { mergeReady, type MergeReady } from "./merge-ready";
import type { DecisionRow, SweepResult } from "./server";
import { waitingCounts, waitingItems, type WaitingItem } from "./waiting";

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

function inEnvironment(id: string, environmentId: string, updatedAt: number, overrides: Partial<PluginSidebarThread> = {}): PluginSidebarThread {
  return thread(id, updatedAt, {
    environment: { id: environmentId, name: environmentId, branchName: `feat/${environmentId}`, path: null, isWorktree: true, providerId: null, workspaceDisplayKind: null },
    ...overrides,
  });
}

function decision(key: string, overrides: Partial<DecisionRow> = {}): DecisionRow {
  return {
    taskId: `id-${key}`, key, title: `Decide ${key}`, kind: "decision", summary: "", request: "", askerThreadId: null,
    defaultPick: "Ship it", dueDate: null, isOverdue: false, hasDefaulted: false,
    parentKey: null, parentTitle: null,
    ...overrides,
  };
}

function pr(overrides: Partial<Extract<GitHubStatusRow, { outcome: "available" }>["pullRequest"]> = {}): GitHubStatusRow {
  return {
    outcome: "available",
    pullRequest: {
      number: 42, title: "Add the Inbox page", url: "https://github.com/acme/app/pull/42", state: "open", attention: "ready_to_merge",
      checks: { state: "passing", totalCount: 12, passedCount: 12 }, baseRefName: "main", headRefName: "feat/inbox",
      updatedAt: "2026-12-01T10:00:00Z", autoMerge: false, inMergeQueue: false, review: { state: "approved" },
      ...overrides,
    },
  };
}

function ready(overrides: Partial<MergeReady> = {}): MergeReady {
  return {
    environmentId: "env-1", thread: inEnvironment("lead", "env-1", 10), number: 42, title: "Add the Inbox page",
    url: "https://github.com/acme/app/pull/42", baseRefName: "main", headRefName: "feat/inbox",
    checks: "12 of 12 checks passed", review: "Approved", updatedAt: 5,
    ...overrides,
  };
}

const approvalItem = (overrides: Partial<DecisionRow> = {}): WaitingItem => ({
  kind: "approve", id: "task:id-NM-1", projectId: "proj", row: decision("NM-1", { kind: "approval", ...overrides }),
});
const decideItem = (overrides: Partial<DecisionRow> = {}): WaitingItem => ({
  kind: "decide", id: "task:id-NM-2", projectId: "proj", row: decision("NM-2", overrides),
});
const replyItem = (overrides: Partial<PluginSidebarThread> = {}): WaitingItem => ({
  kind: "reply", id: "thread:t1", thread: thread("t1", 1, { hasPendingInteraction: true, ...overrides }),
});

// Routes

test("the panel's sub-path is the list, one action's list, or one item", () => {
  assert.deepEqual(parseInboxRoute(""), { page: "list", kind: null });
  assert.deepEqual(parseInboxRoute("merge"), { page: "list", kind: "merge" });
  assert.deepEqual(parseInboxRoute(inboxRoutePath({ page: "answers" })), { page: "answers" });
  assert.deepEqual(parseInboxRoute("nonsense"), { page: "list", kind: null });
  assert.deepEqual(parseInboxRoute("item/thread%3Athr_a1"), { page: "item", id: "thread:thr_a1" });
  // An item id that holds a slash survives the round trip.
  assert.deepEqual(parseInboxRoute(inboxRoutePath({ page: "item", id: "task:a/b" })), { page: "item", id: "task:a/b" });
  assert.equal(inboxRoutePath({ page: "list", kind: null }), "");
  assert.equal(inboxRoutePath({ page: "list", kind: "decide" }), "decide");
});

test("a handled item hands over to the next one, else the one before", () => {
  const items = [replyItem(), approvalItem(), decideItem()];
  assert.equal(neighbourOf(items, "task:id-NM-1").next?.id, "task:id-NM-2");
  assert.equal(neighbourOf(items, "task:id-NM-1").previous?.id, "thread:t1");
  assert.equal(neighbourOf(items, "task:id-NM-2").next, null);
  // An item that already left the list points at the head of what remains.
  assert.equal(neighbourOf(items, "task:gone").next?.id, "thread:t1");
});

// Merge

test("a pull request GitHub calls ready to merge is listed once per environment, under its root thread", () => {
  const lead = inEnvironment("lead", "env-1", 10);
  const worker = inEnvironment("worker", "env-1", 99, { parentThreadId: "lead" });
  const found = mergeReady([worker, lead], { "env-1": pr() });
  assert.equal(found.length, 1);
  assert.equal(found[0]!.thread.id, "lead");
  assert.equal(found[0]!.checks, "12 of 12 checks passed");
  assert.equal(found[0]!.review, "Approved");
  assert.equal(found[0]!.baseRefName, "main");
});

test("nothing is offered to merge until GitHub says ready, and never what merges on its own", () => {
  const threads = [inEnvironment("a", "env-1", 1), inEnvironment("b", "env-2", 1), inEnvironment("c", "env-3", 1), inEnvironment("d", "env-4", 1), inEnvironment("e", "env-5", 1, { isArchived: true })];
  const found = mergeReady(threads, {
    "env-1": pr({ attention: "checks_pending" }),
    "env-2": pr({ autoMerge: true }),
    "env-3": pr({ inMergeQueue: true }),
    "env-4": pr({ state: "draft" }),
    "env-5": pr(),
    "env-6": { outcome: "absent" },
  });
  assert.deepEqual(found, []);
  assert.deepEqual(mergeReady(threads, undefined), []);
});

test("a dismissed pull request URL is left out of the Inbox without hiding another pull request", () => {
  const threads = [inEnvironment("a", "env-1", 1), inEnvironment("b", "env-2", 2)];
  const found = mergeReady(
    threads,
    {
      "env-1": pr({ number: 42, url: "https://github.com/acme/app/pull/42" }),
      "env-2": pr({ number: 43, url: "https://github.com/acme/app/pull/43" }),
    },
    new Set(["https://github.com/acme/app/pull/42"]),
  );
  assert.deepEqual(found.map((entry) => entry.number), [43]);
});

test("Merge sits between Approve and Decide, and is counted", () => {
  const items = waitingItems([thread("asks", 1, { hasPendingInteraction: true })], [{ projectId: "proj", rows: [decision("NM-2"), decision("NM-1", { kind: "approval" })], undelivered: [] }], [ready()]);
  assert.deepEqual(items.map((item) => item.kind), ["reply", "approve", "merge", "decide"]);
  const counts = waitingCounts(items);
  assert.equal(counts.merge, 1);
  assert.equal(counts.all, 4);
});

// What a run asks

const interaction = (payload: unknown, status = "pending") => ({ id: "int-1", status, threadId: "t1", payload });

test("a command approval is described and can be answered from the dock", () => {
  const ask = toAsk(interaction({ kind: "approval", availableDecisions: ["allow_once", "allow_for_session", "deny"], reason: "Needs the network", subject: { kind: "command", command: "npm publish" } }));
  assert.deepEqual(ask, { kind: "approval", id: "int-1", subject: "Run a command", detail: "npm publish", reason: "Needs the network", answerable: true });
});

test("a permission grant is answered in the thread, not from the dock", () => {
  const ask = toAsk(interaction({ kind: "approval", availableDecisions: ["allow_once", "deny"], reason: null, subject: { kind: "permission_grant" } }));
  assert.equal(ask?.kind === "approval" && ask.answerable, false);
  const spec = dockFor(replyItem(), ask);
  assert.equal(spec.primary?.id, "open-thread");
  assert.deepEqual(spec.secondary, []);
});

test("an interaction that is no longer pending asks nothing", () => {
  assert.equal(toAsk(interaction({ kind: "approval", availableDecisions: [], subject: { kind: "command", command: "ls" } }, "resolved")), null);
  assert.equal(firstAsk([interaction({ kind: "user_question", questions: [] }), null, "junk"]), null);
});

// The dock, per item

const ids = (spec: ReturnType<typeof dockFor>) => ({
  primary: spec.primary?.id ?? null,
  secondary: spec.secondary.map((action) => action.id),
  quiet: spec.quiet.map((action) => action.id),
});

test("an approval asked by a run: allow once on Enter, deny beside it", () => {
  const ask = toAsk(interaction({ kind: "approval", availableDecisions: ["allow_once", "deny"], reason: null, subject: { kind: "command", command: "rm -rf build" } }));
  assert.deepEqual(ids(dockFor(replyItem(), ask)), { primary: "allow", secondary: ["deny"], quiet: ["open-thread"] });
});

test("one question with a few options: each option is a button and none of them is Enter", () => {
  const ask = toAsk(
    interaction({
      kind: "user_question",
      questions: [{ id: "q1", prompt: "Which queue?", allowFreeText: true, multiSelect: false, options: [{ label: "pg-boss", value: "pg" }, { label: "BullMQ", value: "bull", description: "Needs Redis" }] }],
    }),
  );
  const spec = dockFor(replyItem(), ask);
  assert.equal(spec.primary, null);
  assert.deepEqual(spec.secondary.map((action) => [action.id, action.value ?? null, action.label]), [
    ["pick", "pg", "pg-boss"],
    ["pick", "bull", "BullMQ"],
    ["reply", null, "Something else…"],
  ]);
});

test("several questions, or one with several picks, are answered in the thread", () => {
  const several = toAsk(
    interaction({
      kind: "user_question",
      questions: [
        { id: "q1", prompt: "One?", allowFreeText: true, multiSelect: false },
        { id: "q2", prompt: "Two?", allowFreeText: true, multiSelect: false },
      ],
    }),
  );
  assert.equal(dockQuestion(several), null);
  assert.deepEqual(ids(dockFor(replyItem(), several)), { primary: "open-thread", secondary: [], quiet: [] });
  const multi = toAsk(interaction({ kind: "user_question", questions: [{ id: "q1", prompt: "Which?", allowFreeText: false, multiSelect: true, options: [{ label: "A", value: "a" }] }] }));
  assert.equal(dockFor(replyItem(), multi).primary?.id, "open-thread");
});

test("a run that ended its turn with a question takes a written reply", () => {
  const spec = dockFor(replyItem({ hasPendingInteraction: false, indicator: "waiting-for-input" }), null);
  assert.equal(spec.primary?.id, "reply");
  assert.equal(spec.primary?.form?.kind, "note");
});

test("a failed run: retry on Enter, reply and dismiss beside it", () => {
  const item: WaitingItem = { kind: "fix", id: "thread:t9", source: "run", thread: thread("t9", 1, { isUnread: true, indicator: "unread-error" }) };
  const spec = dockFor(item);
  assert.deepEqual(ids(spec), { primary: "retry-run", secondary: ["reply", "mark-seen"], quiet: ["open-thread"] });
  assert.equal(spec.secondary[1]?.label, "Dismiss");
});

test("an answer that never arrived: send it again, or let it go", () => {
  const item: WaitingItem = {
    kind: "fix", id: "answer:id-NM-7", source: "answer", projectId: "proj",
    answer: { taskId: "id-NM-7", key: "NM-7", title: "Pick a queue", answer: "pg-boss", outcome: "failed", threadId: "thr_a", detail: null },
  };
  assert.deepEqual(ids(dockFor(item)), { primary: "retry-delivery", secondary: ["let-go"], quiet: ["open-task"] });
  assert.equal(itemLine(item).note, "Not delivered");
});

test("an answer with nobody to send it to: let it go on Enter, no resend", () => {
  for (const outcome of ["no-asker", "asker-gone"] as const) {
    const item: WaitingItem = {
      kind: "fix", id: "answer:id-NM-8", source: "answer", projectId: "proj",
      answer: { taskId: "id-NM-8", key: "NM-8", title: "Pick a queue", answer: "pg-boss", outcome, threadId: null, detail: null },
    };
    assert.deepEqual(ids(dockFor(item)), { primary: "let-go", secondary: [], quiet: ["open-task"] });
  }
});

test("an approval task: approve on Enter, decline asks for an optional note", () => {
  const spec = dockFor(approvalItem());
  assert.deepEqual(ids(spec), { primary: "approve", secondary: ["decline"], quiet: ["answered-elsewhere", "open-task"] });
  assert.equal(spec.primary?.form, undefined);
  const decline = spec.secondary[0]!.form;
  assert.equal(decline?.kind === "note" && decline.required, false);
});

test("a decision follows its default: accept it, keep one already taken, or write the answer when there is none", () => {
  assert.equal(dockFor(decideItem()).primary?.id, "accept-default");
  assert.equal(dockFor(decideItem({ hasDefaulted: true })).primary?.id, "dismiss");
  const open = dockFor(decideItem({ defaultPick: null }));
  assert.equal(open.primary?.id, "answer");
  assert.equal(open.primary?.form?.kind === "note" && open.primary.form.required, true);
  assert.deepEqual(open.secondary, []);
});

test("a merge always stops at a confirm step that names the pull request and its base", () => {
  const item: WaitingItem = { kind: "merge", id: "merge:env-1", thread: inEnvironment("lead", "env-1", 10), request: ready() };
  const spec = dockFor(item);
  assert.equal(spec.primary?.label, "Merge #42");
  assert.deepEqual(spec.primary?.form, { kind: "merge", number: 42, base: "main" });
  assert.deepEqual(spec.secondary.map((action) => action.id), ["dismiss-merge"]);
  assert.deepEqual(spec.quiet.map((action) => action.id), ["open-pr", "open-thread"]);
  assert.deepEqual(itemLine(item), {
    title: "Add the Inbox page", preview: "12 of 12 checks passed · Approved", reference: "#42", note: "Ready to merge", noteTone: "good", since: 5,
  });
});

test("a row says what is due: overdue in red, a default already taken as a warning", () => {
  const overdue = itemLine(decideItem({ dueDate: "2026-12-11", isOverdue: true }));
  assert.match(overdue.note ?? "", /^Overdue since Dec 11/);
  assert.equal(overdue.noteTone, "danger");
  assert.equal(itemLine(decideItem({ dueDate: "2026-12-11", isOverdue: true, hasDefaulted: true })).noteTone, "warning");
  assert.equal(itemLine(decideItem()).preview, "Default: Ship it");
});

const cleared = (key: string, asker: SweepResult["cleared"][number]["asker"] = "told"): SweepResult["cleared"][number] => ({
  projectId: "proj",
  taskId: `id-${key}`,
  key,
  title: `Decide ${key}`,
  asker,
});

test("a refresh names what it cleared, and says when the asker was not told", () => {
  assert.deepEqual(sweepNotices({ supported: true, cleared: [], failed: [] }), []);
  // An Opsdesk without the sweep checked nothing; the refresh is then a plain read.
  assert.deepEqual(sweepNotices({ supported: false, cleared: [], failed: [] }), []);

  assert.deepEqual(sweepNotices({ supported: true, cleared: [cleared("NM-8")], failed: [] }), [
    { tone: "success", title: "Cleared NM-8", description: "You already answered it in a thread." },
  ]);
  // The recording thread asked, or nobody did: there is nobody left to tell.
  assert.deepEqual(sweepNotices({ supported: true, cleared: [cleared("NM-8", "recorder"), cleared("NM-9", "none")], failed: [] }), [
    { tone: "success", title: "Cleared 2 decisions", description: "NM-8 and NM-9. You already answered them in a thread." },
  ]);
  assert.deepEqual(sweepNotices({ supported: true, cleared: [cleared("NM-8"), cleared("NM-9", "failed"), cleared("NM-10", "gone")], failed: [] }), [
    {
      tone: "warning",
      title: "Cleared 3 decisions",
      description: "NM-8, NM-9 and NM-10. You already answered them in a thread. The threads that asked NM-9 and NM-10 were not told.",
    },
  ]);
  const many = ["NM-1", "NM-2", "NM-3", "NM-4", "NM-5", "NM-6"].map((key) => cleared(key));
  assert.match(sweepNotices({ supported: true, cleared: many, failed: [] })[0]!.description ?? "", /^NM-1, NM-2, NM-3, NM-4 and 2 more\./);
});

test("a refresh says what it could not check", () => {
  const notices = sweepNotices({
    supported: true,
    cleared: [cleared("NM-8")],
    failed: [
      { name: "NM-9", reason: "An answer given in the inbox is still being delivered." },
      { name: "ledger", reason: "Tasks is busy." },
    ],
  });
  assert.deepEqual(notices.map((notice) => notice.title), ["Cleared NM-8", "Couldn’t check for answered decisions"]);
  assert.equal(notices[1]!.tone, "warning");
  assert.equal(notices[1]!.description, "NM-9: An answer given in the inbox is still being delivered. (and 1 more)");
});
