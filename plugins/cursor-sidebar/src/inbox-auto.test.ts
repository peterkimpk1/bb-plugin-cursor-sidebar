import assert from "node:assert/strict";
import { test } from "node:test";
import { AUTO_NOTE, AUTO_OFF, createInboxAuto, firstAnswer, type InboxAutoState } from "./inbox-auto";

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

function kit({ enabled = true, threads = [], waiting = {}, rows = [], fail = false }: {
  enabled?: boolean; threads?: object[]; waiting?: Record<string, object[]>; rows?: object[]; fail?: boolean;
} = {}) {
  let state: InboxAutoState = { ...AUTO_OFF, enabled };
  const resolved: { threadId: string; interactionId: string; resolution: unknown }[] = [];
  const answered: { taskId: string; answer: { kind: string; note?: string } }[] = [];
  const warned: string[] = [];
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
  return { auto, resolved, answered, warned, state: () => state };
}

test("the first answer is the first option of every question, with a note that nobody picked it", () => {
  assert.deepEqual(firstAnswer(asks("int-1", question("format", ["CSV", "XLSX"]), question("where", ["Menu"], { multiSelect: true }))), {
    askId: "int-1",
    resolution: {
      kind: "user_answer",
      answers: { format: { selected: ["v:CSV"], freeText: AUTO_NOTE }, where: { selected: ["v:Menu"], freeText: AUTO_NOTE } },
    },
    answer: "CSV; Menu",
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
  assert.deepEqual(state().recent, [{ at: 7, title: "Run a", answer: "Yes", threadId: "a", taskKey: null }]);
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
    ],
  });
  await auto.sweep();
  assert.deepEqual(answered.map((entry) => entry.taskId), ["id-NM-1"]);
  assert.equal(answered[0]!.answer.kind, "answer");
  assert.match(answered[0]!.answer.note ?? "", /^Ship it \(the default, taken automatically/);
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
  assert.equal(auto.set(true).enabled, true);
  await auto.sweep();
  assert.equal(resolved.length, 1);
  auto.set(false);
  await auto.onInteraction(thread("b"), asks("int-9", question("q", ["Yes"])));
  assert.equal(resolved.length, 1);
});
