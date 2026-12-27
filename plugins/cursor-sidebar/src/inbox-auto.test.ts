import assert from "node:assert/strict";
import { test } from "node:test";
import { AUTO_APPROVED_NOTE, AUTO_NOTE, AUTO_OFF, AUTO_REVIEW_NOTE, inboxAutoSchema, createInboxAuto, firstAnswer, type InboxAutoState } from "./inbox-auto";

const option = (label: string) => ({ label, value: `v:${label}` });
const question = (id: string, labels: string[], overrides: object = {}) => ({
  id, prompt: `${id}?`, options: labels.map(option), allowFreeText: true, multiSelect: false, ...overrides,
});
const asks = (id: string, ...questions: object[]) => ({ id, status: "pending", payload: { kind: "user_question", questions } });
const command = { id: "int-cmd", status: "pending", payload: { kind: "approval", subject: { kind: "command", command: "rm -rf build" }, availableDecisions: ["allow_once", "deny"] } };

const thread = (id: string, overrides: object = {}) => ({
  id, title: `Run ${id}`, titleFallback: null, archivedAt: null, visibility: "visible", hasPendingInteraction: true, ...overrides,
});
const row = (key: string, overrides: object = {}) => ({
  taskId: `id-${key}`, key, title: `Decide ${key}`, kind: "decision", summary: "", request: "", askerThreadId: "thr_asker",
  defaultPick: "Ship it", dueDate: null, isOverdue: false, hasDefaulted: false, parentKey: null, parentTitle: null, ...overrides,
});

function kit({ enabled = true, approvals = false, threads = [], waiting = {}, rows = [], fail = false, outcome = "delivered" }: {
  enabled?: boolean; approvals?: boolean; threads?: object[]; waiting?: Record<string, object[]>; rows?: object[]; fail?: boolean; outcome?: string;
} = {}) {
  let state: InboxAutoState = { ...AUTO_OFF, enabled, approvals };
  const resolved: { threadId: string; interactionId: string; resolution: unknown }[] = [];
  const answered: { taskId: string; answer: { kind: string; note?: string } }[] = [];
  const warned: string[] = [];
  const letGo: string[] = [];
  const auto = createInboxAuto({
    sdk: {
      threads: {
        list: async () => threads,
        interactions: {
          list: async ({ threadId }: { threadId: string }) => waiting[threadId] ?? [],
          resolve: async (input: (typeof resolved)[number]) => {
            resolved.push(input);
            if (fail) throw new Error("The run is gone.");
          },
        },
      },
    } as never,
    decisions: {
      list: async () => ({ available: true, reason: null, projects: [{ projectId: "proj", name: "p", rows, undelivered: [], error: null }] }) as never,
      answer: async (input) => {
        answered.push(input as never);
        return { ok: true, error: null, delivery: { outcome, threadId: null, detail: null } };
      },
      acknowledgeDelivery: async ({ taskId }) => {
        letGo.push(taskId);
        return { ok: true, error: null };
      },
    },
    read: () => state,
    write: (next) => {
      state = next;
    },
    changed: () => {},
    warn: (message) => warned.push(message),
    now: () => 7,
  });
  return { auto, resolved, answered, warned, letGo, state: () => state };
}

test("the first answer is the first option of every question, with a note that nobody picked it", () => {
  assert.deepEqual(firstAnswer(asks("int-1", question("format", ["CSV", "XLSX"]), question("where", ["Menu"], { multiSelect: true }))), {
    askId: "int-1",
    resolution: {
      kind: "user_answer",
      answers: { format: { selected: ["v:CSV"], freeText: AUTO_NOTE }, where: { selected: ["v:Menu"], freeText: AUTO_NOTE } },
    },
    answer: "CSV; Menu",
    asked: {
      kind: "questions",
      questions: [
        { prompt: "format?", options: [{ label: "CSV", description: null }, { label: "XLSX", description: null }] },
        { prompt: "where?", options: [{ label: "Menu", description: null }] },
      ],
    },
  });
});

test("Auto leaves commands, questions with nothing to pick, and forms that cannot carry its note", () => {
  assert.equal(firstAnswer(command), null);
  assert.equal(firstAnswer(asks("int-2", question("why", []))), null);
  assert.equal(firstAnswer(asks("int-3", question("format", ["CSV"]), question("why", []))), null);
  assert.equal(firstAnswer(asks("int-4", question("grant", ["Allow"], { allowFreeText: false }))), null);
  assert.equal(firstAnswer({ ...asks("int-5", question("format", ["CSV"])), status: "resolved" }), null);
});

test("while Auto is off, nothing is answered", async () => {
  const { auto, resolved, answered } = kit({ enabled: false, threads: [thread("a")], waiting: { a: [asks("int-1", question("q", ["Yes"]))] }, rows: [row("NM-1")] });
  await auto.onInteraction(thread("a"), asks("int-1", question("q", ["Yes"])));
  await auto.sweep();
  assert.deepEqual([resolved, answered], [[], []]);
});

test("a new question is answered once, and kept in the list of what Auto took", async () => {
  const { auto, resolved, state } = kit({ threads: [thread("a")], waiting: { a: [asks("int-1", question("q", ["Yes", "No"]))] } });
  await auto.onInteraction(thread("a"), asks("int-1", question("q", ["Yes", "No"])));
  await auto.sweep();
  assert.equal(resolved.length, 1);
  assert.deepEqual(state().recent, [{ at: 7, title: "Run a", answer: "Yes", threadId: "a", taskKey: null, asked: { kind: "questions", questions: [{ prompt: "q?", options: [{ label: "Yes", description: null }, { label: "No", description: null }] }] } }]);
});

test("a hidden or archived thread is not in the Inbox, so Auto leaves it", async () => {
  const { auto, resolved } = kit();
  await auto.onInteraction(thread("h", { visibility: "hidden" }), asks("int-1", question("q", ["Yes"])));
  await auto.onInteraction(thread("z", { archivedAt: 1 }), asks("int-2", question("q", ["Yes"])));
  assert.deepEqual(resolved, []);
});

test("a decision takes its default and says so; approvals and decisions with no default wait", async () => {
  const { auto, answered } = kit({
    rows: [
      row("NM-1"),
      row("NM-2", { kind: "approval", defaultPick: null }),
      row("NM-3", { kind: "approval", defaultPick: "Roll it out" }),
      row("NM-4", { defaultPick: null }),
      row("NM-5", { hasDefaulted: true }),
      row("NM-6", { defaultPick: "Hold it until Peter picks 1 or 2, pending his answer" }),
    ],
  });
  await auto.sweep();
  assert.deepEqual(answered.map((entry) => entry.taskId), ["id-NM-1"]);
  assert.equal(answered[0]!.answer.kind, "answer");
  assert.match(answered[0]!.answer.note ?? "", /^Ship it \(the default, taken automatically/);
});

test("a decision to run an extra review is taken at any number; one that accepts an open finding waits", async () => {
  const { auto, answered } = kit({
    rows: [
      row("NM-1", { title: "Approve a tenth review of PR #5706?", defaultPick: "Approve one tenth review.", request: "Read 9 rated it P1. It is fixed." }),
      row("NM-2", { title: "Ship page help with four known limits?" }),
      row("NM-3", { title: "Let a running query finish?", request: "The review rated it P0." }),
    ],
  });
  await auto.sweep();
  assert.deepEqual(answered.map((entry) => entry.taskId), ["id-NM-1"]);
});

test("an answer with no thread to tell is let go, so it does not land in the Inbox; one that failed to arrive stays", async () => {
  const nobody = kit({ rows: [row("NM-1", { askerThreadId: null })], outcome: "no-asker" });
  await nobody.auto.sweep();
  assert.deepEqual([nobody.answered.length, nobody.letGo], [1, ["id-NM-1"]]);
  const failed = kit({ rows: [row("NM-1")], outcome: "failed" });
  await failed.auto.sweep();
  assert.deepEqual([failed.answered.length, failed.letGo], [1, []]);
});

test("the same request filed over and over is answered three times, then waits; others go through", async () => {
  const title = "Approve a seventh review of PR #5752?";
  const { auto, answered, warned } = kit({
    approvals: true,
    rows: [
      ...["NM-1", "NM-2", "NM-3", "NM-4", "NM-5"].map((key) => row(key, { kind: "approval", defaultPick: null, title })),
      row("NM-6", { kind: "approval", defaultPick: null, title: "Approve an eighth review of PR #5752?" }),
    ],
  });
  await auto.sweep();
  await auto.sweep();
  assert.deepEqual(answered.map((entry) => entry.taskId), ["id-NM-1", "id-NM-2", "id-NM-3", "id-NM-6"]);
  assert.equal(warned.length, 2);
});

test("an answer that fails is not retried: it stays in the Inbox", async () => {
  const { auto, resolved, warned, state } = kit({ fail: true, threads: [thread("a")], waiting: { a: [asks("int-1", question("q", ["Yes"]))] } });
  await auto.sweep();
  await auto.sweep();
  assert.equal(resolved.length, 1);
  assert.equal(warned.length, 1);
  assert.deepEqual(state().recent, []);
});

test("turning Auto on takes what already waits; turning it off stops it", async () => {
  const { auto, resolved } = kit({ enabled: false, threads: [thread("a")], waiting: { a: [asks("int-1", question("q", ["Yes"]))] } });
  assert.equal(auto.set({ enabled: true }).enabled, true);
  await auto.sweep();
  assert.equal(resolved.length, 1);
  auto.set({ enabled: false });
  await auto.onInteraction(thread("b"), asks("int-9", question("q", ["Yes"])));
  assert.equal(resolved.length, 1);
});

test("with approvals on, Auto approves and says nobody read it; taste sign-offs and reserved ones wait", async () => {
  const approval = (key: string, title: string, overrides: object = {}) => row(key, { kind: "approval", defaultPick: null, title, ...overrides });
  const { auto, answered, state } = kit({
    approvals: true,
    rows: [
      approval("NM-1", "Approve one more review for PR #12"),
      approval("NM-2", "Decision: Checkbox, sign off on the look? (PR #5272)"),
      approval("NM-3", "Approve the team update"),
      approval("NM-4", "Choose the recovery path"),
      approval("NM-5", "Approve the rollout", { request: "Why it matters.\n\nOwner words: required" }),
      approval("NM-6", "Approve the second rollout"),
    ],
  });
  await auto.sweep();
  assert.deepEqual(answered, [
    // A review is covered by the owner's standing rule, so the agent is told not to ask again.
    { projectId: "proj", taskId: "id-NM-1", answer: { kind: "approve", note: AUTO_REVIEW_NOTE } },
    { projectId: "proj", taskId: "id-NM-6", answer: { kind: "approve", note: AUTO_APPROVED_NOTE } },
  ] as never);
  assert.equal(state().recent[0]?.answer, "Approved");
});

test("the approvals switch does nothing while Auto is off, and turning it on takes what waits", async () => {
  const rows = [row("NM-1", { kind: "approval", defaultPick: null, title: "Approve one more review" })];
  const { auto, answered } = kit({ enabled: false, rows });
  auto.set({ approvals: true });
  await auto.sweep();
  assert.equal(answered.length, 0);
  assert.deepEqual(auto.set({ enabled: true }), { ...AUTO_OFF, enabled: true, approvals: true });
  await auto.sweep();
  assert.equal(answered.length, 1);
});

test("a taste sign-off asked as a question or a decision waits, and so does any question of a run with one open", async () => {
  const taste = row("NM-1", { kind: "approval", defaultPick: null, title: "Checkbox, sign off on the look?", askerThreadId: "b" });
  const { auto, resolved, answered } = kit({ approvals: true, rows: [taste, row("NM-2", { title: "Sign off on the new page?" })] });
  await auto.onInteraction(thread("a"), asks("int-1", question("q", ["Yes"], { prompt: "Do you sign off on the design?" })));
  await auto.onInteraction(thread("b"), asks("int-2", question("q", ["Build it"])));
  await auto.sweep();
  assert.deepEqual([resolved, answered], [[], []]);
});

test("with multiple choice off, a run's questions wait while decisions are still taken; turning it on takes what waits", async () => {
  const { auto, resolved, answered } = kit({ threads: [thread("a")], waiting: { a: [asks("int-1", question("q", ["Yes"]))] }, rows: [row("NM-1")] });
  auto.set({ questions: false });
  await auto.onInteraction(thread("a"), asks("int-1", question("q", ["Yes"])));
  await auto.sweep();
  assert.deepEqual([resolved.length, answered.length], [0, 1]);
  auto.set({ questions: true });
  await auto.sweep();
  assert.equal(resolved.length, 1);
});

test("what a task asked is kept with Auto's answer, cut when it is very long", async () => {
  const { auto, state } = kit({ rows: [row("NM-1", { request: "**Why:** it matters." }), row("NM-2", { request: "x".repeat(9000) })] });
  await auto.sweep();
  const [long, short] = state().recent.map((pick) => (pick.asked?.kind === "task" ? pick.asked.request : null));
  assert.equal(short, "**Why:** it matters.");
  assert.equal(long, `${"x".repeat(4000)}…`);
});

test("a state saved before the narrower switches existed keeps doing what it did", () => {
  const pick = { at: 1, title: "Run a", answer: "Yes", threadId: "a", taskKey: null };
  assert.deepEqual(inboxAutoSchema.parse({ enabled: true, recent: [pick] }), { enabled: true, questions: true, approvals: false, recent: [{ ...pick, asked: null }] });
});
