import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { createFakePluginHost, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import plugin from "./server";

const interaction = (id: string) => ({
  id, threadId: "thr_a", status: "pending",
  payload: { kind: "user_question", questions: [{ id: "q", prompt: "Which format?", allowFreeText: true, multiSelect: false, options: [{ label: "CSV", value: "csv" }, { label: "XLSX", value: "xlsx" }] }] },
});
const decision = {
  taskId: "t1", key: "NM-1", title: "Which host?", kind: "decision", summary: "", request: "", askerThreadId: "thr_a",
  defaultPick: "Mini", dueDate: null, isOverdue: false, hasDefaulted: false, parentKey: null, parentTitle: null,
};

test("the plugin server saves the switch, answers a new question from its event, and decisions from its timer", async () => {
  const resolved: string[] = [];
  const answered: string[] = [];
  const { bb, harness } = createFakePluginHost({
    pluginId: "cursor-sidebar",
    sdk: {
      subscribe: () => () => {},
      hosts: { list: async () => [] },
      threads: {
        list: async () => [],
        interactions: { resolve: async (input: { interactionId: string }) => void resolved.push(input.interactionId) },
      },
      plugins: {
        callRpc: async ({ method, input }: { method: string; input: { taskId?: string } }) => {
          if (method === "listProjects") return { projects: [{ id: "proj", name: "p", hasTasksProject: true }] };
          if (method === "getDecisions") return { rows: answered.length === 0 ? [decision] : [], undelivered: [] };
          if (method === "listLabels") return { labels: [] };
          if (method === "listComments") return { comments: [{ id: "c", kind: "user", createdAt: new Date().toISOString(), body: "**Peter decided:** Mini (the default, taken automatically: the owner's Inbox is set to take the first answer)" }] };
          assert.equal(method, "answerDecision");
          answered.push(input.taskId!);
          return { ok: true, error: null, delivery: null };
        },
      },
    } as never,
  });
  // The harness's own database is a native module this repository does not compile.
  const db = new DatabaseSync(":memory:");
  const storage = {
    database: () => db,
    migrate: (_db: unknown, statements: readonly string[]) => {
      for (const statement of statements) db.exec(statement);
    },
  };
  await plugin(new Proxy(bb, { get: (target, key) => (key === "storage" ? storage : Reflect.get(target, key)) }));
  const thread = makeThreadResponse({ id: "thr_a", title: "Count sheet export" });
  const ask = (id: string) => harness.emitThreadEvent("interaction.pending", { thread, interaction: interaction(id) } as never);

  assert.deepEqual(await harness.callRpc("inboxAuto", {}), { enabled: false, questions: true, approvals: false, recent: [] });
  await ask("int-1");
  await harness.runSchedule("inbox-auto");
  assert.deepEqual([resolved, answered], [[], []], "off by default");

  await harness.callRpc("setInboxAuto", { enabled: true });
  assert.deepEqual((await ask("int-2")).errors, []);
  await harness.runSchedule("inbox-auto");
  assert.deepEqual([resolved, answered], [["int-2"], ["t1"]]);
  const state = (await harness.callRpc("inboxAuto", {})) as { enabled: boolean; recent: { answer: string }[] };
  assert.equal(state.enabled, true);
  assert.deepEqual(state.recent.map((pick) => pick.answer).sort(), ["CSV", "Mini"]);


  const { answers } = (await harness.callRpc("inboxAnswers", {})) as { answers: { by: string; taskKey: string; answer: string }[] };
  assert.deepEqual(answers.map(({ by, taskKey, answer }) => [by, taskKey, answer]), [["auto", "NM-1", "Mini"]]);

  await harness.callRpc("setInboxAuto", { enabled: false });
  await ask("int-3");
  assert.deepEqual(resolved, ["int-2"]);
});
