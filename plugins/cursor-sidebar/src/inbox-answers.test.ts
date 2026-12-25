import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { AUTO_APPROVED_NOTE, AUTO_NOTE, AUTO_REVIEW_NOTE } from "./inbox-auto";
import { ANSWER_MIGRATIONS, createInboxAnswers, readQuestionAnswer, readTaskAnswer } from "./inbox-answers";

const T0 = Date.parse("2026-12-24T12:00:00Z");
const comment = (body: string, kind = "user", minute = 0) => ({ id: `${body}${minute}`, kind, body, createdAt: new Date(T0 + minute * 60_000).toISOString() });
const approval = { approval: true, suggested: null };
const decision = { approval: false, suggested: "Ship it" };
const read = (task: typeof approval | typeof decision, ...comments: ReturnType<typeof comment>[]) => {
  const answer = readTaskAnswer(task, comments);
  return answer === null ? null : [answer.by, answer.answer, answer.followed];
};

test("an answer written by the Inbox says who gave it and whether it was the suggestion", () => {
  assert.deepEqual(read(approval, comment("**Peter approved.**")), ["owner", "Approved", true]);
  assert.deepEqual(read(approval, comment(`**Peter approved.** ${AUTO_APPROVED_NOTE}`)), ["auto", "Approved", true]);
  assert.deepEqual(read(approval, comment(`**Peter approved.** ${AUTO_REVIEW_NOTE}`)), ["auto", "Approved", true]);
  assert.deepEqual(read(approval, comment("**Peter declined.** needs notes")), ["owner", "Declined. needs notes", false]);
  assert.deepEqual(read(decision, comment("**Peter decided:** Ship it (the default).")), ["owner", "Ship it", true]);
  assert.deepEqual(read(decision, comment("**Peter decided:** Ship it (the default, taken automatically: the owner's Inbox is set to take the first answer)")), ["auto", "Ship it", true]);
  assert.deepEqual(read(decision, comment("**Peter decided:** Hold it a week")), ["owner", "Hold it a week", false]);
});

test("an answer given in a thread is read from the thread's own words", () => {
  const said = comment('Decided: approved, "run it", Peter in thr_a', "agent", -5);
  assert.deepEqual(read(approval, said, comment("**Peter already answered this elsewhere.** Closing the record; there is nothing new to act on.")), ["owner", 'approved, "run it", Peter in thr_a', true]);
  assert.deepEqual(read(approval, comment("**Peter already answered this elsewhere.** Closing the record; there is nothing new to act on.")), ["owner", "Answered in a thread", null]);
  assert.equal(read(approval, comment("Peter asked for an update", "agent"), comment("Status changed", "system")), null);
});

const interaction = (status: string, selected: string[], freeText: string | null) => ({
  id: "int-1", status, resolvedAt: status === "resolved" ? T0 : null,
  payload: { kind: "user_question", questions: [{ id: "q", prompt: "Which?", allowFreeText: true, options: [{ label: "CSV", value: "a" }, { label: "XLSX", value: "b" }] }] },
  resolution: status === "resolved" ? { kind: "user_answer", answers: { q: { selected, freeText } } } : null,
});

test("a question's answer names the pick, the owner's words, and Auto", () => {
  const open = { title: "Run a", threadId: "thr_a" };
  const facts = (value: unknown) => {
    const answer = readQuestionAnswer(open, value);
    return answer === null || answer === "open" ? answer : [answer.by, answer.answer, answer.followed];
  };
  assert.equal(facts(interaction("pending", [], null)), "open");
  assert.equal(facts(interaction("interrupted", [], null)), null);
  assert.deepEqual(facts(interaction("resolved", ["a"], null)), ["owner", "CSV", true]);
  assert.deepEqual(facts(interaction("resolved", ["a"], AUTO_NOTE)), ["auto", "CSV", true]);
  assert.deepEqual(facts(interaction("resolved", ["b"], null)), ["owner", "XLSX", false]);
  assert.deepEqual(facts(interaction("resolved", [], "both please")), ["owner", "both please", false]);
});

test("the log keeps an ask while it is open and its answer once it closes, and a failed read closes nothing", async () => {
  const db = new DatabaseSync(":memory:");
  for (const statement of ANSWER_MIGRATIONS) db.exec(statement);
  let question = interaction("pending", [], null);
  const warned: string[] = [];
  const log = createInboxAnswers({
    db, warn: (message) => warned.push(message), now: () => T0 + 60_000,
    sdk: {
      threads: { interactions: { get: async () => question } },
      plugins: { callRpc: async ({ method }: { method: string }) => (method === "listProjects" ? { projects: [] } : { comments: [comment("**Peter approved.**")] }) },
    } as never,
  });
  const row = { taskId: "t1", key: "NM-1", title: "One more review?", kind: "approval" as const, summary: "", request: "Why.", askerThreadId: "thr_a", defaultPick: null, dueDate: null, isOverdue: false, hasDefaulted: false, parentKey: null, parentTitle: null };
  const result = (rows: (typeof row)[], error: string | null = null) => ({ available: true, reason: null, projects: [{ projectId: "p", name: "p", rows, undelivered: [], error }] });

  log.observe(result([row]));
  log.onInteraction({ id: "thr_a", title: "Run a", titleFallback: null, visibility: "visible" }, question);
  await log.sweep(async () => result([row]));
  await log.sweep(async () => result([], "Tasks kept changing"));
  assert.deepEqual(log.list().answers, []);

  question = interaction("resolved", ["b"], null);
  await log.sweep(async () => result([]));
  await log.sweep(async () => result([]));
  assert.deepEqual(log.list().answers.map((answer) => [answer.kind, answer.title, answer.answer]).sort(), [["approval", "One more review?", "Approved"], ["question", "Run a", "XLSX"]]);
  assert.deepEqual(warned, []);
});

test("the first run reads past answers from every page of tasks", async () => {
  const db = new DatabaseSync(":memory:");
  for (const statement of ANSWER_MIGRATIONS) db.exec(statement);
  const task = (key: string) => ({ id: key, projectId: "p", key, title: "Decision: Which host?", description: "Why.\nAsker: thr_a\nDefault: Mini", status: "done", createdAt: new Date(T0).toISOString(), labelIds: ["d"] });
  const callRpc = async ({ method, input }: { method: string; input: { cursor?: string } }) => {
    if (method === "listProjects") return { projects: [{ id: "p" }] };
    if (method === "listLabels") return { labels: [{ id: "d", name: "decision" }] };
    if (method === "listComments") return { comments: [comment("**Peter decided:** Mini (the default).")] };
    return input.cursor === undefined ? { tasks: [task("NM-1")], nextCursor: "next" } : { tasks: [task("NM-2")], nextCursor: null };
  };
  const passed = (input: { outputSchema: { parse(value: unknown): unknown } } & Parameters<typeof callRpc>[0]) => callRpc(input).then((value) => input.outputSchema.parse(value));
  const log = createInboxAnswers({ db, warn: assert.fail, now: () => T0, sdk: { threads: {}, plugins: { callRpc: passed } } as never });
  await log.sweep(async () => ({ available: true, reason: null, projects: [] }));
  assert.deepEqual(log.list().answers.map(({ taskKey, title, suggested, threadId, followed }) => [taskKey, title, suggested, threadId, followed]).sort(), [["NM-1", "Which host?", "Mini", "thr_a", true], ["NM-2", "Which host?", "Mini", "thr_a", true]]);
});
