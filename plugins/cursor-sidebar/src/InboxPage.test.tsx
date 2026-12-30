import assert from "node:assert/strict";
import { after, afterEach, test } from "node:test";
import { JSDOM } from "jsdom";
import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import type { Ask, AskResolution, InboxRoute } from "./inbox-model";
import type { InboxAutoChange, InboxAutoState } from "./inbox-auto";
import type { InboxHost } from "./InboxPage";
import type { MergeReady } from "./merge-ready";
import type { DecisionAnswer, DecisionRow, SweepResult } from "./server";
import type { Decisions } from "./useDecisions";
import type { WaitingItem } from "./waiting";

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/" });
const globals: Record<string, unknown> = {
  window: dom.window,
  document: dom.window.document,
  navigator: dom.window.navigator,
  HTMLElement: dom.window.HTMLElement,
  Element: dom.window.Element,
  Node: dom.window.Node,
  Event: dom.window.Event,
  MouseEvent: dom.window.MouseEvent,
  KeyboardEvent: dom.window.KeyboardEvent,
  IS_REACT_ACT_ENVIRONMENT: true,
};
const previous = new Map<string, PropertyDescriptor | undefined>();
for (const [name, value] of Object.entries(globals)) {
  previous.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
}
process.env.RTL_SKIP_AUTO_CLEANUP = "true";
// Loaded after the DOM globals: React decides how it listens for input when it first loads.
const { installTestPluginRuntime } = await import("@get-bb/plugin-sdk/testing/app");
installTestPluginRuntime();
const { act, cleanup, fireEvent, render } = await import("@testing-library/react");
const { InboxPage } = await import("./InboxPage");
// jsdom draws no images, so a preview only needs an address.
URL.createObjectURL = () => "blob:preview";
URL.revokeObjectURL = () => {};

afterEach(() => {
  cleanup();
  dom.window.localStorage.clear();
});
after(() => {
  for (const [name, descriptor] of previous) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else delete (globalThis as Record<string, unknown>)[name];
  }
  dom.window.close();
});

function thread(id: string, overrides: Partial<PluginSidebarThread> = {}): PluginSidebarThread {
  return {
    id, projectId: "proj", title: id, titleFallback: null, displayTitle: `Run ${id}`,
    parentThreadId: null, lifecycleOwnerThreadId: null, parentNotifications: "auto",
    sourceThreadId: null, sectionId: null, originKind: null, originPluginId: null,
    providerId: "claude-code", status: "idle", runtimeStatus: "idle", queuedWork: "none",
    hasPendingInteraction: false,
    activity: { workflows: 0, backgroundAgents: 0, backgroundCommands: 0, planMode: 0 },
    indicator: "none", indicatorLabel: null, isUnread: false, isPinned: false,
    pinnedAt: null, pinSortKey: null, isArchived: false, archivedAt: null,
    href: `/threads/${id}`, isHidden: false, environment: null, host: null,
    createdAt: 0, updatedAt: 1, lastReadAt: null, latestAttentionAt: 0,
    ...overrides,
  };
}

function row(key: string, overrides: Partial<DecisionRow> = {}): DecisionRow {
  return {
    taskId: `id-${key}`, key, title: `Decide ${key}`, kind: "decision", summary: "Why it matters.", request: "", askerThreadId: null,
    defaultPick: "Ship it", dueDate: null, isOverdue: false, hasDefaulted: false, parentKey: null, parentTitle: null,
    ...overrides,
  };
}

const request: MergeReady = {
  environmentId: "env-1", thread: thread("lead"), number: 42, title: "Add the Inbox page", url: "https://github.com/acme/app/pull/42",
  baseRefName: "main", headRefName: "feat/inbox", checks: "12 of 12 checks passed", review: "Approved", updatedAt: 5,
};

const ITEMS: WaitingItem[] = [
  { kind: "reply", id: "thread:asks", thread: thread("asks", { hasPendingInteraction: true }) },
  { kind: "approve", id: "task:id-NM-1", projectId: "proj", row: row("NM-1", { kind: "approval", title: "Approve the rollout" }) },
  { kind: "merge", id: "merge:env-1", thread: request.thread, request },
  { kind: "decide", id: "task:id-NM-2", projectId: "proj", row: row("NM-2") },
];

interface Calls {
  went: InboxRoute[];
  answered: { taskId: string; answer: DecisionAnswer }[];
  resolved: { threadId: string; askId: string; resolution: AskResolution }[];
  merged: { environmentId: string; method: string }[];
  dismissed: string[];
  told: string[];
  closed: { taskId: string; note: string }[];
  letGo: string[];
  swept: number;
  auto: InboxAutoChange[];
  threads: string[];
  attached: { taskId: string; names: string[] }[];
}

function harness(ask: Ask | null = null) {
  const calls: Calls = { went: [], answered: [], resolved: [], merged: [], dismissed: [], told: [], closed: [], letGo: [], swept: 0, auto: [], threads: [], attached: [] };
  // What the next press of Refresh finds; a test sets it before pressing.
  const sweep: { result: SweepResult } = { result: { supported: true, cleared: [], failed: [] } };
  const decisions: Decisions = {
    state: { status: "ready", projects: [], checkedAt: 0, refreshError: null },
    count: 0,
    overdue: 0,
    refresh: async () => {},
    answer: async (_projectId, taskId, answer) => {
      calls.answered.push({ taskId, answer });
      return { outcome: "delivered", threadId: "thr_a", detail: null };
    },
    closeAnsweredElsewhere: async (_projectId, taskId, note) => {
      calls.closed.push({ taskId, note });
    },
    sweep: async () => {
      calls.swept++;
      return sweep.result;
    },
    retryDelivery: async () => null,
    acknowledgeDelivery: async (_projectId, taskId) => {
      calls.letGo.push(taskId);
    },
  };
  const host: InboxHost = {
    go: (route) => calls.went.push(route),
    openThread: (id) => calls.threads.push(id),
    openUrl: () => {},
    taskHref: (key) => `/tasks/${key}`,
    Chat: ({ threadId }) => <div data-chat={threadId} />,
    Markdown: ({ content }) => <div data-markdown="">{content}</div>,
    ProviderMark: () => null,
    projectName: () => "npi-manager",
    asks: async () => ask,
    resolveAsk: async (threadId, askId, resolution) => {
      calls.resolved.push({ threadId, askId, resolution });
    },
    sendMessage: async () => {},
    retryRun: async () => {},
    markSeen: async () => {},
    answers: async () => ({
      days: 21,
      answers: [
        { id: "1", at: 1, by: "owner", kind: "approval", title: "Dashboard look?", answer: "Declined. needs notes", suggested: "Approve", followed: false, threadId: null, taskKey: "OPS-1", asked: { kind: "task", request: "Three screens." } },
        { id: "2", at: 1, by: "auto", kind: "decision", title: "Which host?", answer: "Mini", suggested: "Mini", followed: true, threadId: null, taskKey: "OPS-2", asked: { kind: "task", request: "" } },
        { id: "3", at: 1, by: "owner", kind: "question", title: "Run a", answer: "XLSX", suggested: "CSV", followed: false, threadId: "thr_a", taskKey: null, asked: { kind: "questions", questions: [{ prompt: "Which?", options: [{ label: "CSV", description: null, picked: false }, { label: "XLSX", description: null, picked: true }] }] } },
      ],
    }),
    attachShots: async (taskId, files) => {
      if (files.some((file) => file.name === "refused.png")) throw new Error("refused.png was not attached, so nothing was sent.");
      calls.attached.push({ taskId, names: files.map((file) => file.name) });
      return files.map((file, index) => ({ id: `ATT${index}`, name: file.name }));
    },
    merge: async (environmentId, method) => {
      calls.merged.push({ environmentId, method });
    },
    dismissMerge: async (url) => {
      calls.dismissed.push(url);
    },
    notify: (_tone, title) => calls.told.push(title),
    now: () => 60_000,
  };
  return { calls, decisions, host, sweep };
}

function open(route: InboxRoute, ask: Ask | null = null, items: readonly WaitingItem[] = ITEMS, state: InboxAutoState | null = { enabled: false, questions: true, approvals: false, recent: [] }) {
  const kit = harness(ask);
  const auto = { state, set: async (change: InboxAutoChange) => void kit.calls.auto.push(change) };
  const view = render(<InboxPage route={route} items={items} decisions={kit.decisions} auto={auto} threadsLoading={false} host={kit.host} />);
  return { ...kit, ...view };
}

const dockAction = (container: HTMLElement, id: string) => container.querySelector<HTMLElement>(`[data-dock-action="${id}"]`);
const settle = () => act(async () => {});

test("the list groups what waits by the action it needs, and a row opens its item", async () => {
  const { container, calls } = open({ page: "list", kind: null });
  await settle();
  assert.deepEqual(
    Array.from(container.querySelectorAll("[data-inbox-kind]")).map((section) => section.getAttribute("data-inbox-kind")),
    ["reply", "approve", "merge", "decide"],
  );
  assert.match(container.textContent ?? "", /4 waiting on you/);
  // Nothing is answered from the list: a row holds no action of its own.
  assert.equal(container.querySelector("[data-dock-action]"), null);
  act(() => container.querySelector<HTMLElement>('[data-inbox-row="merge:env-1"]')!.click());
  assert.deepEqual(calls.went, [{ page: "item", id: "merge:env-1" }]);
});

test("a filter shows one action, and an empty one offers everything again", async () => {
  const { container, calls } = open({ page: "list", kind: "fix" });
  await settle();
  assert.match(container.querySelector("[data-inbox-empty]")?.textContent ?? "", /Nothing to fix/);
  const everything = Array.from(container.querySelectorAll("button")).find((button) => button.textContent === "Show everything");
  act(() => everything!.click());
  assert.deepEqual(calls.went, [{ page: "list", kind: null }]);
});

test("Refresh clears decisions already answered in a thread, and names them", async () => {
  const { container, calls, sweep } = open({ page: "list", kind: null });
  await settle();
  assert.equal(calls.swept, 0, "opening the Inbox reads it; it closes nothing");
  sweep.result = {
    supported: true,
    cleared: [
      { projectId: "proj", taskId: "id-NM-8", key: "NM-8", title: "Allow a fourth read", asker: "told" },
      { projectId: "proj", taskId: "id-NM-9", key: "NM-9", title: "Keep Restock", asker: "none" },
    ],
    failed: [],
  };
  await act(async () => container.querySelector<HTMLElement>('button[aria-label="Refresh the Inbox"]')!.click());
  assert.equal(calls.swept, 1);
  assert.deepEqual(calls.told, ["Cleared 2 decisions"]);
});

test("a refresh that clears nothing says nothing", async () => {
  const { container, calls } = open({ page: "list", kind: null });
  await settle();
  await act(async () => container.querySelector<HTMLElement>('button[aria-label="Refresh the Inbox"]')!.click());
  assert.equal(calls.swept, 1);
  assert.deepEqual(calls.told, []);
});

test("approving from the dock records the answer and moves on to the next item", async () => {
  const { container, calls } = open({ page: "item", id: "task:id-NM-1" });
  await settle();
  assert.equal(container.querySelector("[data-dock-primary]")?.textContent?.includes("Approve"), true);
  await act(async () => dockAction(container, "approve")!.click());
  assert.deepEqual(calls.answered, [{ taskId: "id-NM-1", answer: { kind: "approve", note: "" } }]);
  assert.deepEqual(calls.told, ["NM-1 approved"]);
  assert.deepEqual(calls.went, [{ page: "item", id: "merge:env-1" }]);
});

test("declining opens a note in the dock; the note goes with the answer", async () => {
  const { container, calls } = open({ page: "item", id: "task:id-NM-1" });
  await settle();
  act(() => dockAction(container, "decline")!.click());
  assert.deepEqual(calls.answered, []);
  const form = container.querySelector<HTMLFormElement>('[data-dock-form="decline"]')!;
  const field = form.querySelector("textarea")!;
  act(() => {
    fireEvent.change(field, { target: { value: "Not before the count" } });
  });
  await act(async () => {
    fireEvent.submit(form);
  });
  assert.deepEqual(calls.answered, [{ taskId: "id-NM-1", answer: { kind: "decline", note: "Not before the count" } }]);
});

test("a decline takes pasted and picked screenshots, and links them in the answer", async () => {
  const { container, calls } = open({ page: "item", id: "task:id-NM-1" });
  await settle();
  act(() => dockAction(container, "decline")!.click());
  const form = container.querySelector<HTMLFormElement>('[data-dock-form="decline"]')!;
  const png = (name: string) => new dom.window.File(["x"], name, { type: "image/png" });
  const previews = () => [...form.querySelectorAll("img")].map((image) => image.alt);
  act(() => void fireEvent.paste(form.querySelector("textarea")!, { clipboardData: { files: [png("image.png")], types: ["Files"] } }));
  act(() => void fireEvent.change(form.querySelector('input[type="file"]')!, { target: { files: [png("header.png"), png("wrong.png")] } }));
  assert.deepEqual(previews(), ["image.png", "header.png", "wrong.png"]);
  // Text copied from a sheet brings a picture along; the text is what was meant.
  act(() => void fireEvent.paste(form.querySelector("textarea")!, { clipboardData: { files: [png("cells.png")], types: ["text/plain", "Files"] } }));
  act(() => void fireEvent.drop(form, { dataTransfer: { files: [new dom.window.File(["x"], "notes.pdf", { type: "application/pdf" })], types: ["Files"] } }));
  assert.match(form.querySelector('[role="alert"]')!.textContent!, /Only PNG/);
  act(() => form.querySelector<HTMLElement>('[aria-label="Remove wrong.png"]')!.click());
  assert.deepEqual(previews(), ["image.png", "header.png"]);
  act(() => void fireEvent.change(form.querySelector("textarea")!, { target: { value: "The header is cut off" } }));
  await act(async () => void fireEvent.submit(form));
  assert.deepEqual(calls.attached, [{ taskId: "id-NM-1", names: ["image.png", "header.png"] }]);
  const answer = calls.answered[0]!.answer as { kind: string; note: string };
  assert.equal(answer.kind, "decline");
  assert.match(answer.note, /^The header is cut off\n\n2 screenshots are attached/);
  assert.match(answer.note, /!\[header\.png\]\(\/api\/v1\/plugins\/tasks\/http\/attachments\/download\?attachmentId=ATT1\)/);
});

test("a screenshot that cannot be attached stops the answer and keeps the note", async () => {
  const { container, calls } = open({ page: "item", id: "task:id-NM-1" });
  await settle();
  act(() => dockAction(container, "decline")!.click());
  const form = () => container.querySelector<HTMLFormElement>('[data-dock-form="decline"]')!;
  act(() => void fireEvent.change(form().querySelector("textarea")!, { target: { value: "See this" } }));
  act(() => void fireEvent.paste(form(), { clipboardData: { files: [new dom.window.File(["x"], "refused.png", { type: "image/png" })], types: ["Files"] } }));
  await act(async () => void fireEvent.submit(form()));
  assert.deepEqual(calls.answered, []);
  assert.match(container.textContent!, /refused\.png was not attached, so nothing was sent/);
  assert.equal(form().querySelector("textarea")!.value, "See this");
  assert.equal(form().querySelectorAll("img").length, 1);
});

test("a merge is not sent until its confirm step is submitted", async () => {
  const { container, calls } = open({ page: "item", id: "merge:env-1" });
  await settle();
  act(() => dockAction(container, "merge")!.click());
  assert.deepEqual(calls.merged, []);
  const form = container.querySelector<HTMLFormElement>('[data-dock-form="merge"]')!;
  assert.match(form.textContent ?? "", /Merge #42 into main/);
  assert.match(form.textContent ?? "", /cannot be undone/);
  await act(async () => {
    fireEvent.submit(form);
  });
  assert.deepEqual(calls.merged, [{ environmentId: "env-1", method: "squash" }]);
  assert.deepEqual(calls.told, ["Merged #42"]);
});

test("a ready pull request can be dismissed from the dock without merging it", async () => {
  const { container, calls } = open({ page: "item", id: "merge:env-1" });
  await settle();
  await act(async () => {
    dockAction(container, "dismiss-merge")!.click();
  });
  assert.deepEqual(calls.merged, []);
  assert.deepEqual(calls.dismissed, ["https://github.com/acme/app/pull/42"]);
  assert.deepEqual(calls.told, ["#42 dismissed"]);
  assert.deepEqual(calls.went, [{ page: "item", id: "task:id-NM-2" }]);
});

test("a run's approval shows what it asks, and Allow once answers it", async () => {
  const ask: Ask = { kind: "approval", id: "int-1", subject: "Run a command", detail: "npm publish", reason: null, answerable: true };
  const { container, calls } = open({ page: "item", id: "thread:asks" }, ask);
  await settle();
  assert.match(container.textContent ?? "", /npm publish/);
  assert.ok(container.querySelector('[data-chat="asks"]'));
  await act(async () => dockAction(container, "allow")!.click());
  assert.deepEqual(calls.resolved, [{ threadId: "asks", askId: "int-1", resolution: { decision: "allow_once", grantedPermissions: null } }]);
});

test("a question's options answer it from the dock", async () => {
  const ask: Ask = {
    kind: "question", id: "int-2",
    questions: [{ id: "q1", prompt: "Which queue?", allowFreeText: false, multiSelect: false, options: [{ label: "pg-boss", value: "pg", description: null }, { label: "BullMQ", value: "bull", description: null }] }],
  };
  const { container, calls } = open({ page: "item", id: "thread:asks" }, ask);
  await settle();
  assert.equal(container.querySelector("[data-dock-primary]"), null);
  const pick = Array.from(container.querySelectorAll<HTMLElement>('[data-dock-action="pick"]')).find((button) => button.textContent === "BullMQ")!;
  await act(async () => pick.click());
  assert.deepEqual(calls.resolved, [{ threadId: "asks", askId: "int-2", resolution: { kind: "user_answer", answers: { q1: { selected: ["bull"] } } } }]);
});

test("Enter takes the dock's main action only once the page has settled, and J walks the queue", async () => {
  const { calls } = open({ page: "item", id: "task:id-NM-2" });
  await settle();
  // The press that opened the page cannot also answer it.
  await act(async () => {
    fireEvent.keyDown(dom.window.document.body, { key: "Enter" });
  });
  assert.deepEqual(calls.answered, []);
  act(() => {
    fireEvent.keyDown(dom.window.document.body, { key: "k" });
  });
  assert.deepEqual(calls.went, [{ page: "item", id: "merge:env-1" }]);
  act(() => {
    fireEvent.keyDown(dom.window.document.body, { key: "Escape" });
  });
  assert.deepEqual(calls.went.at(-1), { page: "list", kind: null });
});

test("an item that left the Inbox says it is handled and offers the next one", async () => {
  const { container, calls } = open({ page: "item", id: "task:gone" });
  await settle();
  assert.match(container.textContent ?? "", /This one is handled/);
  const next = Array.from(container.querySelectorAll("button")).find((button) => button.textContent === "Next in the Inbox");
  act(() => next!.click());
  assert.deepEqual(calls.went, [{ page: "item", id: "thread:asks" }]);
});

test("on a phone the item page carries its own way back and one queue stepper", async () => {
  // jsdom has no matchMedia; a phone answers yes to the narrow query.
  const narrow = { matches: true, addEventListener: () => {}, removeEventListener: () => {} };
  Object.defineProperty(dom.window, "matchMedia", { value: () => narrow, configurable: true });
  try {
    const { container, calls } = open({ page: "item", id: "task:id-NM-1" });
    await settle();
    assert.equal(container.querySelectorAll("[data-inbox-stepper]").length, 1);
    const back = container.querySelector<HTMLElement>("[data-inbox-phone-bar] button");
    assert.match(back?.getAttribute("aria-label") ?? "", /^Back to the Inbox, 4 waiting$/);
    act(() => back!.click());
    assert.deepEqual(calls.went, [{ page: "list", kind: null }]);
    cleanup();
  } finally {
    delete (dom.window as unknown as Record<string, unknown>).matchMedia;
  }
});

test("at desktop width the item page has no phone bar", async () => {
  const { container } = open({ page: "item", id: "task:id-NM-1" });
  await settle();
  assert.equal(container.querySelector("[data-inbox-phone-bar]"), null);
  assert.equal(container.querySelectorAll("[data-inbox-stepper]").length, 1);
});

test("the task link opens inside BB, so the way back survives", async () => {
  const { container } = open({ page: "item", id: "task:id-NM-1" });
  await settle();
  const links = Array.from(container.querySelectorAll<HTMLAnchorElement>('a[href="/tasks/NM-1"]'));
  assert.equal(links.length, 2);
  // A target makes BB load the whole window again, which empties its back history.
  assert.deepEqual(links.map((link) => link.getAttribute("target")), [null, null]);
});

test("clearing an item without answering it takes one press and asks for nothing", async () => {
  const defaulted: WaitingItem = { kind: "decide", id: "task:id-NM-5", projectId: "proj", row: row("NM-5", { hasDefaulted: true }) };
  const lost: WaitingItem = {
    kind: "fix", id: "answer:id-NM-6", source: "answer", projectId: "proj",
    answer: { taskId: "id-NM-6", key: "NM-6", title: "Lost", answer: "", outcome: "no-asker", threadId: null, detail: null },
  };
  const press = async (id: string, action: string) => {
    const { container, calls } = open({ page: "item", id }, null, [...ITEMS, defaulted, lost]);
    await settle();
    await act(async () => dockAction(container, action)!.click());
    assert.equal(container.querySelector("[data-dock-form]"), null);
    cleanup();
    return calls;
  };
  assert.deepEqual((await press("task:id-NM-1", "answered-elsewhere")).closed, [{ taskId: "id-NM-1", note: "" }]);
  assert.deepEqual((await press("task:id-NM-5", "dismiss")).answered, [{ taskId: "id-NM-5", answer: { kind: "dismiss" } }]);
  assert.deepEqual((await press("answer:id-NM-6", "let-go")).letGo, ["id-NM-6"]);
});

test("an approval shows its whole request and the conversation of the thread that asked", async () => {
  const asked: WaitingItem = {
    kind: "approve", id: "task:id-NM-6", projectId: "proj",
    row: row("NM-6", { kind: "approval", defaultPick: null, request: "Every screen, in full.", askerThreadId: "thr_asker" }),
  };
  const { container, calls } = open({ page: "item", id: asked.id }, null, [asked]);
  await settle();
  assert.equal(container.querySelector("[data-chat]")?.getAttribute("data-chat"), "thr_asker");
  assert.equal(container.querySelector("[data-markdown]")?.textContent, "Every screen, in full.");
  // One scroll holds both, the ask last, next to the dock.
  const parts = container.querySelector("[data-inbox-scroll]")!.querySelectorAll("[data-inbox-chat], [data-inbox-ask]");
  assert.deepEqual(Array.from(parts, (part) => part.hasAttribute("data-inbox-ask")), [false, true]);
  act(() => dockAction(container, "open-thread")!.click());
  assert.deepEqual(calls.threads, ["thr_asker"]);
});

test("a task with no asker recorded keeps its summary and offers no thread", async () => {
  const { container } = open({ page: "item", id: "task:id-NM-1" });
  await settle();
  assert.equal(container.querySelector("[data-inbox-chat]"), null);
  assert.equal(dockAction(container, "open-thread"), null);
  assert.equal(container.querySelector("[data-markdown]")?.textContent, "Why it matters.");
});

test("Auto is a switch on the list, and what it answered in the last day is listed", async () => {
  const now = 60_000;
  const day = 24 * 60 * 60_000;
  const { container, calls } = open({ page: "list", kind: null }, null, ITEMS, {
    enabled: true,
    questions: true,
    approvals: false,
    recent: [
      { at: now, title: "Count sheet export", answer: "CSV", threadId: "thr_a", taskKey: null, asked: { kind: "questions", questions: [{ prompt: "Which format?", options: [{ label: "CSV", description: "Opens anywhere" }, { label: "XLSX", description: null }] }] } },
      { at: now - 1, title: "One more review?", answer: "Approved", threadId: null, taskKey: "OPS-9", asked: { kind: "task", request: "The last one found a bug." } },
      { at: now - 2, title: "Older answer", answer: "Yes", threadId: "thr_c", taskKey: null, asked: null },
      { at: now - day, title: "Yesterday", answer: "Old", threadId: "thr_b", taskKey: null, asked: null },
    ],
  });
  await settle();
  const [toggle, questions, approvals] = [...container.querySelectorAll<HTMLElement>("[role=switch]")];
  assert.deepEqual([toggle, questions, approvals].map((each) => [each!.getAttribute("aria-label"), each!.getAttribute("aria-checked")]), [["Auto", "true"], ["Auto-answer questions", "true"], ["Auto-approve requests", "false"]]);
  await act(async () => toggle!.click());
  await act(async () => questions!.click());
  await act(async () => approvals!.click());
  assert.deepEqual(calls.auto, [{ enabled: false }, { questions: false }, { approvals: true }]);
  const picks = container.querySelector("[data-inbox-auto-picks]")!;
  assert.match(picks.textContent ?? "", /Count sheet export.*CSV/);
  assert.doesNotMatch(picks.textContent ?? "", /Yesterday/);

  const rows = [...picks.querySelectorAll<HTMLElement>("[aria-expanded]")];
  assert.equal(rows.length, 3);
  act(() => rows[0]!.click());
  assert.deepEqual(calls.threads, [], "a row opens in place, not on the thread");
  assert.equal(rows[0]!.getAttribute("aria-expanded"), "true");
  assert.match(picks.textContent ?? "", /Which format\?.*CSV.*Opens anywhere.*Auto picked this.*XLSX/);
  assert.equal(picks.querySelectorAll("[data-picked]").length, 1);
  act(() => rows[1]!.click());
  assert.match(picks.textContent ?? "", /Approved.*The last one found a bug\./);
  assert.match(picks.querySelector("a")!.getAttribute("href")!, /OPS-9/);
  act(() => rows[2]!.click());
  assert.match(picks.textContent ?? "", /was not saved with this answer/);
  act(() => [...picks.querySelectorAll("button")].find((each) => each.textContent === "Open thread")!.click());
  assert.deepEqual(calls.threads, ["thr_a"]);
});

test("the Answers tab lists what you and Auto answered, filters it, and opens a row on what was asked", async () => {
  const { container } = open({ page: "answers" });
  await settle();
  const answers = container.querySelector("[data-inbox-answers]")!;
  assert.match(answers.textContent ?? "", /you answered 2 and Auto 1\. You went with the suggestion 0 of 2 times\./);
  assert.equal(container.querySelectorAll("[data-inbox-row]").length, 0, "what waits is on the other tabs");
  const rows = () => [...answers.querySelectorAll<HTMLElement>("[aria-expanded]")];
  const chip = (label: string) => [...answers.querySelectorAll<HTMLElement>("[aria-pressed]")].find((each) => each.textContent!.startsWith(label))!;
  assert.equal(rows().length, 3);
  act(() => chip("Auto").click());
  assert.deepEqual(rows().map((each) => each.textContent!.includes("Which host?")), [true]);
  act(() => chip("Not the suggestion").click());
  assert.equal(rows().length, 2);
  act(() => rows()[0]!.click());
  assert.match(answers.textContent ?? "", /Your answerDeclined\. needs notesSuggested: Approve/);
  act(() => rows()[1]!.click());
  assert.equal(answers.querySelector("[data-picked]")?.textContent, "XLSXYou picked this");
});
