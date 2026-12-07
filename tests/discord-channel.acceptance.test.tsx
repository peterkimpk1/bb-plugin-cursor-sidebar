import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { useLayoutEffect, useState } from "react";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { loadPluginApp, renderSlot, type PluginRpcTestHandlers } from "@get-bb/plugin-sdk/testing/app";
import type { PluginSidebarThread, PluginThreadListProps } from "@get-bb/plugin-sdk/app";
import plugin, { sidebarViewSchema, type cursorSidebarRpcContract } from "../src/server";
import { DEFAULT_SIDEBAR_VIEW } from "../src/sidebar-view";

const MINUTE = 60_000;

function thread(id: string, overrides: Partial<PluginSidebarThread> = {}): PluginSidebarThread {
  return {
    id, title: id, titleFallback: null, projectId: "npi", parentThreadId: null,
    sectionId: null, originKind: null, originPluginId: null, providerId: "codex",
    hasPendingInteraction: false,
    activity: { workflows: 0, backgroundAgents: 0, backgroundCommands: 0, planMode: 0, goals: 0 },
    indicator: "none", indicatorLabel: null, isUnread: false, isPinned: false,
    isArchived: false, environment: null, host: null,
    createdAt: Date.now() - 60 * MINUTE, updatedAt: Date.now() - MINUTE, lastReadAt: null, latestAttentionAt: 0,
    ...overrides,
  };
}

function mount(rpc: Partial<PluginRpcTestHandlers<typeof cursorSidebarRpcContract>>, threads: PluginSidebarThread[], show = DEFAULT_SIDEBAR_VIEW.show) {
  const handlers = {
    // Updated grouping puts today's rows on screen without opening a project.
    sidebarView: () => ({ view: { ...DEFAULT_SIDEBAR_VIEW, groupBy: "updated" as const, show } }),
    setSidebarView: ({ view }: { view: unknown }) => ({ view: sidebarViewSchema.parse(view) }),
    botsList: () => ({ available: false, reason: "not installed", bots: [], threadBindings: [], personalProjectId: null, projectOwners: [] }),
    primaryHost: () => ({ hostId: "mini" }),
    listProjectIcons: () => ({ icons: [] }),
    listWorkspaces: () => ({ workspaces: [] }),
    listThreadSections: () => ({ sections: [] }),
    listThreadOrders: () => ({ orders: [] }),
    threadRuns: ({ threads: asked }) => ({ runs: asked.map(({ threadId }) => ({ threadId, model: null, modelLabel: null, reasoningLevel: null, turnStartedAt: null })) }),
    ...rpc,
  } as PluginRpcTestHandlers<typeof cursorSidebarRpcContract>;
  return loadPluginApp(() => import("../app")).then((app) =>
    renderSlot<PluginThreadListProps, typeof cursorSidebarRpcContract>(app.threadLists[0]!, {
      activeThreadId: null, activeProjectId: "npi", isCompactViewport: false, searchQuery: "", onNavigate: () => {},
      Original: () => null,
    }, {
      rpc: handlers,
      sidebarThreads: { projects: [{ id: "npi", name: "NPI Manager", isPersonal: false }], threads },
    }),
  );
}

const rows = [
  thread("thr_run1", { title: "Discord chore #factory-test 123456", originPluginId: "discord-notifications" }),
  thread("thr_plain", { title: "Plain thread" }),
  thread("thr_other", { title: "Another plugin's thread", originPluginId: "factory-views" }),
];

test("a run the Discord plugin started leads its second line with the Discord mark and its channel; no other row is marked or asked about", async () => {
  const answer = (threadIds: string[]): Record<string, string> => (threadIds.includes("thr_run1") ? { thr_run1: "factory-test" } : {});
  const slot = await mount({ discordChannels: ({ threadIds }) => ({ channels: answer(threadIds) }) }, rows);

  await waitFor(() => expect(document.querySelectorAll("[data-discord-channel]").length).toBeGreaterThan(0));
  const marks = Array.from(document.querySelectorAll<HTMLElement>(".cs-secondary-desktop [data-discord-channel]"));
  expect(marks.map((mark) => mark.textContent)).toEqual(["#factory-test"]);
  const line = marks[0]!.closest<HTMLElement>(".cs-thread-info")!;
  expect(line.closest("[data-thread-row]")?.textContent).toContain("Discord chore #factory-test");
  expect(line.getAttribute("title")).toBe("Discord #factory-test");
  expect(marks[0]!.querySelector('[data-icon="Discord"]')?.getAttribute("aria-hidden")).toBe("true");
  // The focusable row link says where the run came from; other rows do not.
  const link = (id: string) => document.querySelector<HTMLElement>(`a[data-sidebar-thread-id="${id}"]`)!;
  expect(link("thr_run1").getAttribute("aria-description")).toMatch(/^Discord #factory-test\. Swipe left to pin/);
  expect(link("thr_plain").getAttribute("aria-description")).toMatch(/^Swipe left to pin/);
  // Only the thread the Discord plugin spawned is asked about, in one read.
  const calls = slot.inspection.rpcCalls.filter(({ method }) => method === "discordChannels");
  expect(calls.map(({ input }) => input)).toEqual([{ threadIds: ["thr_run1"] }]);
  slot.lifecycle.unmount();
});

test("a saved view from before the toggle shows the mark; Show → Discord channel turns it off, and the choice is saved", async () => {
  // A view saved before this toggle existed has no discord key.
  const { discord: _discord, ...legacyShow } = DEFAULT_SIDEBAR_VIEW.show;
  let saved: unknown = { ...DEFAULT_SIDEBAR_VIEW, groupBy: "updated", show: legacyShow };
  const rpc = {
    sidebarView: () => ({ view: saved }),
    setSidebarView: ({ view }: { view: unknown }) => { saved = sidebarViewSchema.parse(view); return { view: saved }; },
    discordChannels: () => ({ channels: { thr_run1: "factory-test" } }),
  } as unknown as Partial<PluginRpcTestHandlers<typeof cursorSidebarRpcContract>>;
  const first = await mount(rpc, rows);
  await waitFor(() => expect(document.querySelector("[data-discord-channel]")).not.toBeNull());

  fireEvent.keyDown(screen.getByRole("button", { name: "Customize sidebar view" }), { key: "ArrowDown" });
  fireEvent.keyDown(await screen.findByRole("menuitem", { name: /^Show/ }), { key: "ArrowRight" });
  const toggle = await screen.findByRole("menuitemcheckbox", { name: "Discord channel" });
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  fireEvent.click(toggle);
  await waitFor(() => expect((saved as { show: { discord?: boolean } }).show.discord).toBe(false));
  await waitFor(() => expect(document.querySelector("[data-discord-channel]")).toBeNull());
  first.lifecycle.unmount();

  // Mounted again, the list reads the saved choice.
  const second = await mount(rpc, rows);
  await waitFor(() => expect(second.inspection.rpcCalls.some(({ method }) => method === "discordChannels")).toBe(true));
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(document.querySelector("[data-discord-channel]")).toBeNull();
  second.lifecycle.unmount();
});

test("the server passes on only channel ids for the threads asked about, and marks nothing when the Discord plugin cannot answer", async () => {
  let answer: () => Promise<unknown> = async () => ({
    channels: { thr_run1: "factory-test", thr_run2: "Factory <@everyone>", thr_unasked: "elsewhere" },
  });
  const asked: unknown[] = [];
  const host = createFakePluginHost({
    pluginId: "cursor-sidebar",
    sdk: { plugins: { callRpc: async (request: unknown) => { asked.push(request); return answer(); } } } as never,
  });
  plugin(host.bb);

  expect(await host.harness.callRpc("discordChannels", { threadIds: ["thr_run1", "thr_run2", "not a thread"] }))
    .toEqual({ channels: { thr_run1: "factory-test" } });
  expect(asked).toMatchObject([{ pluginId: "discord-notifications", method: "threads.channels", input: { threadIds: ["thr_run1", "thr_run2"] } }]);

  answer = async () => { throw new Error("plugin discord-notifications is not running"); };
  expect(await host.harness.callRpc("discordChannels", { threadIds: ["thr_run1"] })).toEqual({ channels: {} });
  // Nothing to ask about makes no call.
  expect(await host.harness.callRpc("discordChannels", { threadIds: [] })).toEqual({ channels: {} });
  expect(asked).toHaveLength(2);
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((yes) => { resolve = yes; });
  return { promise, resolve };
}

type ProbeProps = { threads: PluginSidebarThread[] };

/** Mounts the hook alone, after the plugin runtime is installed, so a test can change its threads. */
async function probe(handler: (input: { threadIds: string[] }) => Promise<{ channels: Record<string, string> }>, threads: PluginSidebarThread[]) {
  await loadPluginApp(() => import("../app"));
  const { useDiscordChannels } = await import("../src/useDiscordChannels");
  function Probe({ threads: current }: ProbeProps) {
    const channels = useDiscordChannels(current);
    return <output data-probe>{[...channels].map(([id, channel]) => `${id}=${channel}`).join(",")}</output>;
  }
  const slot = renderSlot<ProbeProps, typeof cursorSidebarRpcContract>({ component: Probe }, { threads }, {
    rpc: { discordChannels: handler } as Partial<PluginRpcTestHandlers<typeof cursorSidebarRpcContract>> as PluginRpcTestHandlers<typeof cursorSidebarRpcContract>,
  });
  return { slot, rerender: (next: PluginSidebarThread[]) => slot.lifecycle.rerender(<Probe threads={next} />) };
}

const run = (updatedAt: number) => thread("thr_run1", { originPluginId: "discord-notifications", updatedAt });
const asked = (slot: Awaited<ReturnType<typeof probe>>["slot"]) => slot.inspection.rpcCalls.filter(({ method }) => method === "discordChannels").map(({ input }) => input);

test("a run that changes while it is being asked about is not asked again until the answer comes back, then once at its new version", async () => {
  const answers = [deferred<{ channels: Record<string, string> }>(), deferred<{ channels: Record<string, string> }>()];
  let call = 0;
  const { slot, rerender } = await probe(() => answers[call++]!.promise, [run(1)]);
  await waitFor(() => expect(asked(slot)).toHaveLength(1));
  for (const updatedAt of [2, 3, 4]) rerender([run(updatedAt)]);
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(asked(slot)).toHaveLength(1);
  await act(async () => { answers[0]!.resolve({ channels: {} }); });
  await waitFor(() => expect(asked(slot)).toEqual([{ threadIds: ["thr_run1"] }, { threadIds: ["thr_run1"] }]));
  await act(async () => { answers[1]!.resolve({ channels: { thr_run1: "factory-test" } }); });
  await waitFor(() => expect(document.querySelector("[data-probe]")?.textContent).toBe("thr_run1=factory-test"));
  rerender([run(5)]);
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(asked(slot)).toHaveLength(2);
  slot.lifecycle.unmount();
});

function showWindow() {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
  try {
    document.dispatchEvent(new Event("visibilitychange"));
  } finally {
    delete (document as { visibilityState?: unknown }).visibilityState;
  }
}

test("a retry that comes while a run is being asked about asks it again once that answer comes back empty", async () => {
  const first = deferred<{ channels: Record<string, string> }>();
  let call = 0;
  const { slot } = await probe(async () => (call++ === 0 ? first.promise : { channels: { thr_run1: "factory-test" } }), [run(1)]);
  await waitFor(() => expect(asked(slot)).toHaveLength(1));
  await act(async () => { showWindow(); });
  expect(asked(slot)).toHaveLength(1);
  await act(async () => { first.resolve({ channels: {} }); });
  await waitFor(() => expect(document.querySelector("[data-probe]")?.textContent).toBe("thr_run1=factory-test"));
  expect(asked(slot)).toHaveLength(2);
  slot.lifecycle.unmount();
});

test("a run that changed while its batch was being asked about is asked again when that batch returns, not after the batches behind it", async () => {
  const batches = [deferred<{ channels: Record<string, string> }>(), deferred<{ channels: Record<string, string> }>()];
  let call = 0;
  const more = Array.from({ length: 200 }, (_, i) => thread(`thr_more${i}`, { originPluginId: "discord-notifications", updatedAt: 1 }));
  const many = (updatedAt: number) => [run(updatedAt), ...more];
  const { slot, rerender } = await probe(async () => (call < 2 ? batches[call++]!.promise : { channels: { thr_run1: "factory-test" } }), many(1));
  await waitFor(() => expect(asked(slot)).toHaveLength(1));
  rerender(many(2));
  await act(async () => { batches[0]!.resolve({ channels: {} }); });
  // The second batch is still out: the changed run is asked again anyway, alone.
  await waitFor(() => expect(document.querySelector("[data-probe]")?.textContent).toBe("thr_run1=factory-test"));
  expect(asked(slot).at(-1)).toEqual({ threadIds: ["thr_run1"] });
  await act(async () => { batches[1]!.resolve({ channels: {} }); });
  slot.lifecycle.unmount();
});

test("a run with no answer is asked again when the window comes back into view, though nothing about it changed", async () => {
  let channels: Record<string, string> = {};
  const { slot } = await probe(async () => ({ channels }), [run(1)]);
  await waitFor(() => expect(asked(slot)).toHaveLength(1));
  await new Promise((resolve) => setTimeout(resolve, 20));
  // The Discord plugin is updated, or records the start, after the sidebar asked.
  channels = { thr_run1: "factory-test" };
  await act(async () => { showWindow(); });
  await waitFor(() => expect(document.querySelector("[data-probe]")?.textContent).toBe("thr_run1=factory-test"));
  expect(asked(slot)).toHaveLength(2);
  slot.lifecycle.unmount();
});

test("a run with no answer is asked again after five minutes, with nothing else happening", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  try {
    let channels: Record<string, string> = {};
    const { slot } = await probe(async () => ({ channels }), [run(1)]);
    await waitFor(() => expect(asked(slot)).toHaveLength(1));
    channels = { thr_run1: "factory-test" };
    await act(async () => { vi.advanceTimersByTime(4 * 60_000); });
    expect(asked(slot)).toHaveLength(1);
    await act(async () => { vi.advanceTimersByTime(60_000); });
    await waitFor(() => expect(document.querySelector("[data-probe]")?.textContent).toBe("thr_run1=factory-test"));
    expect(asked(slot)).toHaveLength(2);
    slot.lifecycle.unmount();
  } finally {
    vi.useRealTimers();
  }
});

test("a list unmounted while a batch is out asks nothing more", async () => {
  const first = deferred<{ channels: Record<string, string> }>();
  let call = 0;
  const more = Array.from({ length: 450 }, (_, i) => thread(`thr_more${i}`, { originPluginId: "discord-notifications", updatedAt: 1 }));
  const { slot } = await probe(() => (call++ === 0 ? first.promise : Promise.resolve({ channels: {} })), [run(1), ...more]);
  await waitFor(() => expect(asked(slot)).toHaveLength(1));
  slot.lifecycle.unmount();
  await act(async () => { first.resolve({ channels: {} }); });
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(asked(slot)).toHaveLength(1);
});

test("a lookup that comes back after the list leaves the screen, before React's effect cleanup, asks nothing more", async () => {
  const first = deferred<{ channels: Record<string, string> }>();
  let call = 0;
  const more = Array.from({ length: 450 }, (_, i) => thread(`thr_more${i}`, { originPluginId: "discord-notifications", updatedAt: 1 }));
  await loadPluginApp(() => import("../app"));
  const { useDiscordChannels } = await import("../src/useDiscordChannels");
  let hide = () => {};
  function List({ threads }: ProbeProps) {
    useDiscordChannels(threads);
    return null;
  }
  // What replaces the list answers the first lookup while React commits it:
  // the list is already off the screen, and its effect cleanup has not run.
  function Replacement() {
    useLayoutEffect(() => first.resolve({ channels: {} }), []);
    return null;
  }
  function Host({ threads }: ProbeProps) {
    const [shown, setShown] = useState(true);
    hide = () => setShown(false);
    return shown ? <List threads={threads} /> : <Replacement />;
  }
  const slot = renderSlot<ProbeProps, typeof cursorSidebarRpcContract>({ component: Host }, { threads: [run(1), ...more] }, {
    rpc: { discordChannels: () => (call++ === 0 ? first.promise : Promise.resolve({ channels: {} })) } as Partial<PluginRpcTestHandlers<typeof cursorSidebarRpcContract>> as PluginRpcTestHandlers<typeof cursorSidebarRpcContract>,
  });
  await waitFor(() => expect(asked(slot)).toHaveLength(1));
  // Outside act, React runs effect cleanup in a later task, as it does in the app.
  const scope = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const actEnvironment = scope.IS_REACT_ACT_ENVIRONMENT;
  scope.IS_REACT_ACT_ENVIRONMENT = false;
  try {
    hide();
    await new Promise((resolve) => setTimeout(resolve, 50));
  } finally {
    scope.IS_REACT_ACT_ENVIRONMENT = actEnvironment;
  }
  expect(asked(slot)).toHaveLength(1);
  slot.lifecycle.unmount();
});
