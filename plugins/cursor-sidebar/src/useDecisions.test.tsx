import assert from "node:assert/strict";
import { after, test } from "node:test";
import { JSDOM } from "jsdom";
import type { DecisionProject, DecisionRow } from "./server";
import type { Decisions } from "./useDecisions";

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/" });
const globals: Record<string, unknown> = {
  window: dom.window,
  document: dom.window.document,
  navigator: dom.window.navigator,
  HTMLElement: dom.window.HTMLElement,
  Element: dom.window.Element,
  Node: dom.window.Node,
  Event: dom.window.Event,
  IS_REACT_ACT_ENVIRONMENT: true,
};
const previous = new Map<string, PropertyDescriptor | undefined>();
for (const [name, value] of Object.entries(globals)) {
  previous.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
}
process.env.RTL_SKIP_AUTO_CLEANUP = "true";
// Loaded after the DOM globals: React decides how it listens for input when it first loads.
const { renderSlot } = await import("@get-bb/plugin-sdk/testing/app");
const { act, cleanup, waitFor } = await import("@testing-library/react");
const { useDecisions } = await import("./useDecisions");

after(() => {
  cleanup();
  for (const [name, descriptor] of previous) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else delete (globalThis as Record<string, unknown>)[name];
  }
  dom.window.close();
});

function row(key: string): DecisionRow {
  return {
    taskId: `id-${key}`, key, title: `Approve ${key}`, kind: "approval", summary: "Why it matters.", request: "", askerThreadId: null,
    defaultPick: null, dueDate: null, isOverdue: false, hasDefaulted: false, parentKey: null, parentTitle: null,
  };
}

test("an answer given in one place updates the count everywhere it shows", async () => {
  // Opsdesk's queue: answering a task removes it from every later read.
  const open = new Set(["NM-1", "NM-2"]);
  const project = (): DecisionProject => ({ projectId: "proj", name: "ledger", error: null, rows: [...open].map(row), undelivered: [] });
  const rpc = {
    decisions: () => ({ available: true, reason: null, projects: [project()] }),
    answerDecision: ({ taskId }: { taskId: string }) => {
      open.delete(taskId.replace("id-", ""));
      return { ok: true, error: null, delivery: null };
    },
  };

  // The page and the navigation badge are separate mounts, each with its own hook.
  let page: Decisions | null = null;
  function Page() {
    page = useDecisions(true);
    return <output data-testid="page">{page.count}</output>;
  }
  function Badge() {
    return <output data-testid="badge">{useDecisions(false).count}</output>;
  }
  const options = { rpc } as never;
  const pageSlot = renderSlot({ component: Page }, {}, options);
  const badgeSlot = renderSlot({ component: Badge }, {}, options);
  await waitFor(() => assert.equal(badgeSlot.getByTestId("badge").textContent, "2"));
  assert.equal(pageSlot.getByTestId("page").textContent, "2");

  await act(async () => {
    await page!.answer("proj", "id-NM-1", { kind: "approve", note: "" });
  });

  assert.equal(pageSlot.getByTestId("page").textContent, "1");
  assert.equal(badgeSlot.getByTestId("badge").textContent, "1", "the badge follows the page's answer without waiting for its own poll");
});

test("a sweep takes what it cleared out of every count, and reads again", async () => {
  cleanup();
  // NM-3's answer was recorded in a thread; Opsdesk's sweep closes it.
  const open = new Set(["NM-3", "NM-4"]);
  let reads = 0;
  const rpc = {
    decisions: () => {
      reads++;
      return { available: true, reason: null, projects: [{ projectId: "proj", name: "ledger", error: null, rows: [...open].map(row), undelivered: [] }] };
    },
    clearAnsweredDecisions: () => {
      open.delete("NM-3");
      return { supported: true, cleared: [{ projectId: "proj", taskId: "id-NM-3", key: "NM-3", title: "Approve NM-3", asker: "told" }], failed: [] };
    },
  };
  let page: Decisions | null = null;
  function Page() {
    page = useDecisions(true);
    return <output data-testid="page">{page.state.status === "ready" ? page.state.projects.flatMap((project) => project.rows.map((r) => r.key)).join(" ") : ""}</output>;
  }
  function Badge() {
    return <output data-testid="badge">{useDecisions(false).count}</output>;
  }
  const options = { rpc } as never;
  const pageSlot = renderSlot({ component: Page }, {}, options);
  const badgeSlot = renderSlot({ component: Badge }, {}, options);
  await waitFor(() => assert.equal(pageSlot.getByTestId("page").textContent, "NM-3 NM-4"));

  const before = reads;
  let result: Awaited<ReturnType<Decisions["sweep"]>> | null = null;
  await act(async () => {
    result = await page!.sweep();
  });

  assert.deepEqual(result!.cleared.map((cleared) => cleared.key), ["NM-3"]);
  assert.equal(pageSlot.getByTestId("page").textContent, "NM-4");
  assert.equal(badgeSlot.getByTestId("badge").textContent, "1");
  assert.ok(reads > before, "the sweep ends with a fresh read");
});

test("a sweep that cannot run still refreshes, and reports why", async () => {
  cleanup();
  let reads = 0;
  const rpc = {
    decisions: () => {
      reads++;
      return { available: true, reason: null, projects: [{ projectId: "proj", name: "ledger", error: null, rows: [row("NM-5")], undelivered: [] }] };
    },
    clearAnsweredDecisions: () => {
      throw new Error("Opsdesk is restarting.");
    },
  };
  let page: Decisions | null = null;
  function Page() {
    page = useDecisions(true);
    return <output data-testid="page">{page.count}</output>;
  }
  const pageSlot = renderSlot({ component: Page }, {}, { rpc } as never);
  await waitFor(() => assert.ok(reads > 0));
  await waitFor(() => assert.equal(pageSlot.getByTestId("page").textContent, "1"));

  const before = reads;
  let result: Awaited<ReturnType<Decisions["sweep"]>> | null = null;
  await act(async () => {
    result = await page!.sweep();
  });

  assert.deepEqual(result!.cleared, []);
  assert.equal(result!.failed.length, 1);
  assert.match(result!.failed[0]!.reason, /Opsdesk is restarting/);
  assert.ok(reads > before);
  assert.equal(pageSlot.getByTestId("page").textContent, "1");
});
