import assert from "node:assert/strict";
import { test } from "node:test";
import { createDecisionsBridge } from "./decisions-bridge";

type Call = { pluginId: string; method: string; input: unknown; outputSchema: { parse(value: unknown): unknown } };

/** An Opsdesk that answers each method from `answers`; a function is called with the input. */
function opsdesk(answers: Record<string, unknown | ((input: never) => unknown)>) {
  const calls: { method: string; input: unknown }[] = [];
  const sdk = {
    plugins: {
      callRpc: async ({ method, input, outputSchema }: Call) => {
        calls.push({ method, input });
        if (!(method in answers)) throw new Error(`unknown_method: HTTP 404: plugin "opsdesk" has no rpc method "${method}"`);
        const answer = answers[method];
        return outputSchema.parse(typeof answer === "function" ? (answer as (input: unknown) => unknown)(input) : answer);
      },
    },
  };
  return { bridge: createDecisionsBridge(sdk as never), calls };
}

const PROJECTS = {
  projects: [
    { id: "ledger", name: "ledger", hasTasksProject: true },
    { id: "notes", name: "notes", hasTasksProject: false },
    { id: "shop", name: "shop", hasTasksProject: true },
  ],
};

test("the sweep runs in every project with a Tasks project and gathers what each cleared", async () => {
  const { bridge, calls } = opsdesk({
    listProjects: PROJECTS,
    clearAnsweredDecisions: ({ projectId }: { projectId: string }) =>
      projectId === "ledger"
        ? {
            ok: true,
            error: null,
            cleared: [{ taskId: "t1", key: "NM-8", title: "Allow a fourth read", recordedBy: "thr_a", record: "Decided: yes", asker: "told", askerThreadId: "thr_b", detail: null }],
            failed: [{ key: "NM-9", reason: "An answer given in the inbox is still being delivered." }],
          }
        : { ok: false, error: "Tasks is busy.", cleared: [], failed: [] },
  });

  const result = await bridge.clearAnswered();

  assert.deepEqual(
    calls.filter((call) => call.method === "clearAnsweredDecisions").map((call) => call.input),
    [{ projectId: "ledger" }, { projectId: "shop" }],
  );
  assert.equal(result.supported, true);
  assert.deepEqual(result.cleared, [{ projectId: "ledger", taskId: "t1", key: "NM-8", title: "Allow a fourth read", asker: "told" }]);
  assert.deepEqual(result.failed, [
    { name: "NM-9", reason: "An answer given in the inbox is still being delivered." },
    { name: "shop", reason: "Tasks is busy." },
  ]);
});

test("an Opsdesk without the sweep is not an error: nothing was checked", async () => {
  const { bridge } = opsdesk({ listProjects: PROJECTS });
  assert.deepEqual(await bridge.clearAnswered(), { supported: false, cleared: [], failed: [] });
});

test("no Opsdesk at all: nothing was checked", async () => {
  const { bridge } = opsdesk({});
  assert.deepEqual(await bridge.clearAnswered(), { supported: false, cleared: [], failed: [] });
});

test("a cleared decision leaves the next list read, even inside the shared window", async () => {
  const open = new Set(["NM-8"]);
  const queue = () => ({
    rows: [...open].map((key) => ({ taskId: key, key, title: key, kind: "decision", summary: "", defaultPick: null, dueDate: null, isOverdue: false, hasDefaulted: false, parentKey: null, parentTitle: null })),
    undelivered: [],
  });
  const { bridge } = opsdesk({
    listProjects: { projects: [PROJECTS.projects[0]] },
    getDecisions: queue,
    clearAnsweredDecisions: () => {
      open.delete("NM-8");
      return { ok: true, error: null, cleared: [{ taskId: "NM-8", key: "NM-8", title: "NM-8", asker: "none" }], failed: [] };
    },
  });
  assert.equal((await bridge.list(false)).projects[0]!.rows.length, 1);
  await bridge.clearAnswered();
  assert.equal((await bridge.list(false)).projects[0]!.rows.length, 0, "the shared read from before the sweep is not served again");
});
