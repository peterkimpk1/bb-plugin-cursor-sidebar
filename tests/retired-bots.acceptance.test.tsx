import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, test } from "vitest";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { loadPluginApp, renderSlot, type PluginRpcTestHandlers } from "@get-bb/plugin-sdk/testing/app";
import type { PluginSidebarThread, PluginThreadListProps } from "@get-bb/plugin-sdk/app";
import plugin, { sidebarViewSchema, type BotsListResult, type cursorSidebarRpcContract } from "../src/server";
import { DEFAULT_SIDEBAR_VIEW } from "../src/sidebar-view";

const HOUR = 3_600_000;
const RUNNING = { workflows: 0, backgroundAgents: 1, backgroundCommands: 0, planMode: 0, goals: 0 };
const RETIRED_AT = "2026-12-07T16:00:00.000Z";

function thread(id: string, overrides: Partial<PluginSidebarThread> = {}): PluginSidebarThread {
  return {
    id, title: id, titleFallback: null, projectId: "npi", parentThreadId: null,
    sectionId: null, originKind: null, originPluginId: null, providerId: "codex",
    hasPendingInteraction: false,
    activity: { workflows: 0, backgroundAgents: 0, backgroundCommands: 0, planMode: 0, goals: 0 },
    indicator: "none", indicatorLabel: null, isUnread: false, isPinned: false,
    isArchived: false, environment: null, host: null,
    createdAt: Date.now() - 6 * HOUR, updatedAt: Date.now() - 5 * HOUR, lastReadAt: null, latestAttentionAt: 0,
    ...overrides,
  };
}

/**
 * Bots Sidebar's own `bots_list` answer, as the plugin server receives it. Chief's desk sits under
 * Merge's desk, as it does live, and Chief has a running child.
 */
function upstream(chiefRetiredAt: string | null) {
  return {
    bots: [
      { id: "chief", name: "Chief", role: "Chief of staff", avatar: { color: "#225588" }, mainThreadId: "Chief desk", retiredAt: chiefRetiredAt, soul: "kept out" },
      { id: "merge", name: "Merge", role: "Merge queue", avatar: { color: "#448844" }, mainThreadId: "Merge desk", retiredAt: null },
      // A Bots Sidebar from before retirement existed sends no retiredAt.
      { id: "older", name: "Older", role: "Old record", avatar: { color: "#884422" } },
    ],
    threadBindings: [
      { botId: "merge", threadId: "Merge desk" },
      { botId: "chief", threadId: "Chief desk" },
    ],
    personalProjectId: "personal",
    projectOwners: [],
  };
}

/** A fake bb.sdk.plugins.callRpc that parses its answer with the caller's schema, as the SDK does. */
function bridge(answer: () => unknown) {
  return async ({ outputSchema }: { outputSchema: { parse(value: unknown): unknown } }) => outputSchema.parse(answer());
}

const threads = [
  thread("Merge desk"),
  thread("Chief desk", { parentThreadId: "Merge desk" }),
  thread("Chief work", { parentThreadId: "Chief desk", activity: RUNNING, updatedAt: Date.now() - HOUR }),
];

test("the server passes retiredAt through from Bots Sidebar's bots_list, and an older Bots Sidebar reads as not retired", async () => {
  const host = createFakePluginHost({
    pluginId: "cursor-sidebar",
    sdk: { plugins: { callRpc: bridge(() => upstream(RETIRED_AT)) } } as never,
  });
  plugin(host.bb);
  const result = (await host.harness.callRpc("botsList", {})) as BotsListResult;
  expect(result.bots.map((bot) => [bot.id, bot.retiredAt ?? null])).toEqual([["chief", RETIRED_AT], ["merge", null], ["older", null]]);
  expect(result.threadBindings).toEqual(upstream(RETIRED_AT).threadBindings);
});

type Handlers = PluginRpcTestHandlers<typeof cursorSidebarRpcContract>;

async function mountList(chiefRetiredAt: () => string | null, extra: Partial<Handlers> = {}, onNavigate: () => void = () => {}) {
  const app = await loadPluginApp(() => import("../app"));
  // The real server adapter answers botsList, over Bots Sidebar's upstream answer.
  const host = createFakePluginHost({
    pluginId: "cursor-sidebar",
    sdk: { plugins: { callRpc: bridge(() => upstream(chiefRetiredAt())) } } as never,
  });
  plugin(host.bb);
  const rpc = {
    sidebarView: () => ({ view: { ...DEFAULT_SIDEBAR_VIEW, groupBy: "updated" as const } }),
    setSidebarView: ({ view }) => ({ view: sidebarViewSchema.parse(view) }),
    botsList: () => host.harness.callRpc("botsList", {}) as Promise<BotsListResult>,
    botsAvatars: () => ({ avatars: {} }),
    botsDeskStatus: () => ({ available: false, bots: [] }),
    primaryHost: () => ({ hostId: "mini" }),
    listProjectIcons: () => ({ icons: [] }),
    listWorkspaces: () => ({ workspaces: [] }),
    listThreadSections: () => ({ sections: [] }),
    listThreadOrders: () => ({ orders: [] }),
    threadRuns: ({ threads: asked }) => ({ runs: asked.map(({ threadId }) => ({ threadId, model: null, modelLabel: null, reasoningLevel: null, turnStartedAt: null })) }),
    ...extra,
  } as Partial<Handlers> as Handlers;
  return renderSlot<PluginThreadListProps, typeof cursorSidebarRpcContract>(app.threadLists[0]!, {
    activeThreadId: null, activeProjectId: "npi", isCompactViewport: false, searchQuery: "", onNavigate,
    Original: () => null,
  }, {
    rpc,
    sidebarThreads: { projects: [{ id: "npi", name: "NPI Manager", isPersonal: false }], threads },
  });
}

const botRows = () => Array.from(screen.getByRole("tabpanel", { name: "Bots" }).querySelectorAll("[data-bot-row]"), (row) => row.getAttribute("data-bot-row"));

test("a retired bot has no row in the Bots tab, its work stays its own in Active, and its desk stays in Threads", async () => {
  const slot = await mountList(() => RETIRED_AT);
  fireEvent.click(await screen.findByRole("tab", { name: "Bots" }));
  await waitFor(() => expect(botRows()).toEqual(["merge", "older"]));
  // Merge's conversations are its own desk only: Chief's desk and work stay Chief's, though Chief has no row.
  const bots = screen.getByRole("tabpanel", { name: "Bots" });
  fireEvent.click(within(bots).getByRole("button", { name: "Expand Merge" }));
  await waitFor(() => expect(bots.querySelector('[data-thread-row-id="Merge desk"]')).not.toBeNull());
  expect(Array.from(bots.querySelectorAll("[data-thread-row-id]"), (row) => row.getAttribute("data-thread-row-id"))).toEqual(["Merge desk"]);
  expect(within(bots).queryAllByRole("button", { name: /child thread/ })).toHaveLength(0);

  // Active still names Chief for Chief's running work, never Merge, whose desk is further up.
  fireEvent.click(screen.getByRole("button", { name: /^Active:/ }));
  const panel = screen.getByRole("tabpanel");
  const info = () => panel.querySelector('[data-thread-row-id="Chief work"] .cs-thread-info')?.getAttribute("aria-label");
  await waitFor(() => expect(info()).toMatch(/^Chief · /));

  fireEvent.click(screen.getByRole("button", { name: /^Active:/ }));
  // Chief's desk and its work stay reachable in Threads, under Merge's desk.
  fireEvent.click(screen.getByRole("tab", { name: "Threads" }));
  const desk = (id: string) => screen.getByRole("tabpanel").querySelector<HTMLElement>(`[data-thread-row-id="${id}"]`)!;
  await waitFor(() => expect(desk("Merge desk")).not.toBeNull());
  fireEvent.click(within(desk("Merge desk")).getByRole("button", { name: "Show 1 child thread" }));
  await waitFor(() => expect(desk("Chief desk")).not.toBeNull());
  fireEvent.click(within(desk("Chief desk")).getByRole("button", { name: "Show 1 child thread" }));
  await waitFor(() => expect(screen.getByRole("link", { name: "Chief work" })).toBeTruthy());
  expect(screen.getByRole("link", { name: "Chief desk" })).toBeTruthy();
  slot.lifecycle.unmount();
});

test("a selected bot that retires drops out of the selection and the desk actions", async () => {
  let retiredAt: string | null = null;
  const slot = await mountList(() => retiredAt);
  fireEvent.click(await screen.findByRole("tab", { name: "Bots" }));
  await waitFor(() => expect(botRows()).toEqual(["chief", "merge", "older"]));
  fireEvent.click(screen.getByRole("button", { name: "Select" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Select Chief" }));
  const toolbar = () => screen.getByRole("toolbar", { name: "Desk actions for selected bots" });
  expect(within(toolbar()).getByRole("button", { name: "Replace desks" }).hasAttribute("disabled")).toBe(false);

  retiredAt = RETIRED_AT;
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  await waitFor(() => expect(botRows()).toEqual(["merge", "older"]));
  expect(screen.getByText("0 selected")).toBeTruthy();
  expect(within(toolbar()).getByRole("button", { name: "Replace desks" }).hasAttribute("disabled")).toBe(true);
  expect(within(toolbar()).getByRole("button", { name: /^Switch model/ }).hasAttribute("disabled")).toBe(true);
  slot.lifecycle.unmount();
});

test("a desk dialog or a new conversation opened for a bot that then retires closes, and the bots still listed stay selected", async () => {
  let retiredAt: string | null = null;
  const slot = await mountList(() => retiredAt);
  fireEvent.click(await screen.findByRole("tab", { name: "Bots" }));
  await waitFor(() => expect(botRows()).toEqual(["chief", "merge", "older"]));
  fireEvent.click(screen.getByRole("button", { name: "Select" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Select Chief" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Select Merge" }));
  fireEvent.click(within(screen.getByRole("toolbar", { name: "Desk actions for selected bots" })).getByRole("button", { name: /^Switch model/ }));
  expect(await screen.findByRole("dialog", { name: "Switch desk model for 2 bots" })).toBeTruthy();

  // Its model and expiry were set for Chief and Merge; it must not go on to act for Merge alone.
  retiredAt = RETIRED_AT;
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  await waitFor(() => expect(botRows()).toEqual(["merge", "older"]));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(screen.getByText("1 selected")).toBeTruthy();
  expect((screen.getByRole("checkbox", { name: "Select Merge" }) as HTMLInputElement).checked).toBe(true);
  expect(within(screen.getByRole("toolbar", { name: "Desk actions for selected bots" })).getByRole("button", { name: /^Switch model/ }).hasAttribute("disabled")).toBe(false);
  slot.lifecycle.unmount();

  retiredAt = null;
  const second = await mountList(() => retiredAt);
  fireEvent.click(await screen.findByRole("tab", { name: "Bots" }));
  await waitFor(() => expect(botRows()).toEqual(["chief", "merge", "older"]));
  fireEvent.click(screen.getByRole("button", { name: "New conversation with Chief" }));
  expect(await screen.findByRole("dialog", { name: "New conversation with Chief" })).toBeTruthy();
  retiredAt = RETIRED_AT;
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  await waitFor(() => expect(botRows()).toEqual(["merge", "older"]));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  second.lifecycle.unmount();
});

/** Lets a test hold a request open and finish it later, as a slow server does. */
function held<T>() {
  let finish: (value: T) => void = () => {};
  const promise = new Promise<T>((resolve) => { finish = resolve; });
  return { promise, finish: (value: T) => finish(value) };
}

const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
const retire = async (set: () => void) => {
  set();
  await act(async () => { window.dispatchEvent(new Event("focus")); });
};

test("a desk replacement that finishes after its bot retired leaves a newer dialog and its selection alone, and still refreshes desk status", async () => {
  let retiredAt: string | null = null;
  let statusReads = 0;
  const replace = held<{ results: { botId: string; oldDeskId: string; newDeskId: string; moved: string[]; automationsRetargeted: string[] }[] }>();
  const slot = await mountList(() => retiredAt, {
    botsDeskStatus: () => { statusReads += 1; return { available: false, bots: [] }; },
    botsDeskReplace: () => replace.promise,
  });
  fireEvent.click(await screen.findByRole("tab", { name: "Bots" }));
  await waitFor(() => expect(botRows()).toEqual(["chief", "merge", "older"]));
  fireEvent.click(screen.getByRole("button", { name: "Select" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Select Chief" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Select Merge" }));
  const toolbar = () => screen.getByRole("toolbar", { name: "Desk actions for selected bots" });
  fireEvent.click(within(toolbar()).getByRole("button", { name: "Replace desks" }));
  fireEvent.click(within(await screen.findByRole("dialog", { name: "Replace 2 desks" })).getByRole("button", { name: "Replace 2 desks" }));
  await screen.findByRole("button", { name: "Replacing 2 desks…" });

  // Chief retires while the replacement runs: that dialog closes. A new one opens for Merge and Older.
  await retire(() => { retiredAt = RETIRED_AT; });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  fireEvent.click(screen.getByRole("checkbox", { name: "Select Older" }));
  fireEvent.click(within(toolbar()).getByRole("button", { name: /^Switch model/ }));
  expect(await screen.findByRole("dialog", { name: "Switch desk model for 2 bots" })).toBeTruthy();
  await settle();
  const readsBefore = statusReads;

  await act(async () => {
    replace.finish({ results: ["chief", "merge"].map((botId) => ({ botId, oldDeskId: `${botId}-desk`, newDeskId: `${botId}-new`, moved: [], automationsRetargeted: [] })) });
  });
  await settle();
  expect(statusReads).toBeGreaterThan(readsBefore);
  expect(screen.getByRole("dialog", { name: "Switch desk model for 2 bots" })).toBeTruthy();
  expect(screen.getByText("2 selected")).toBeTruthy();
  slot.lifecycle.unmount();
});

test("a conversation that is created after its bot retired neither closes a newer composer nor navigates away", async () => {
  let retiredAt: string | null = null;
  let navigations = 0;
  const create = held<{ threadId: string }>();
  const slot = await mountList(() => retiredAt, { botsConversationCreate: () => create.promise }, () => { navigations += 1; });
  fireEvent.click(await screen.findByRole("tab", { name: "Bots" }));
  await waitFor(() => expect(botRows()).toEqual(["chief", "merge", "older"]));
  fireEvent.click(screen.getByRole("button", { name: "New conversation with Chief" }));
  const chief = await screen.findByRole("dialog", { name: "New conversation with Chief" });
  fireEvent.click(within(chief).getByTestId("bb-new-thread-composer-submit"));
  await screen.findByText("Creating conversation…");

  await retire(() => { retiredAt = RETIRED_AT; });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  fireEvent.click(screen.getByRole("button", { name: "New conversation with Merge" }));
  expect(await screen.findByRole("dialog", { name: "New conversation with Merge" })).toBeTruthy();

  await act(async () => { create.finish({ threadId: "Chief late" }); });
  await settle();
  expect(screen.getByRole("dialog", { name: "New conversation with Merge" })).toBeTruthy();
  expect(navigations).toBe(0);
  slot.lifecycle.unmount();
});

test("a bot that retires and comes back starts unselected", async () => {
  let retiredAt: string | null = null;
  const slot = await mountList(() => retiredAt);
  fireEvent.click(await screen.findByRole("tab", { name: "Bots" }));
  await waitFor(() => expect(botRows()).toEqual(["chief", "merge", "older"]));
  fireEvent.click(screen.getByRole("button", { name: "Select" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Select Chief" }));

  await retire(() => { retiredAt = RETIRED_AT; });
  await waitFor(() => expect(botRows()).toEqual(["merge", "older"]));
  fireEvent.click(screen.getByRole("checkbox", { name: "Select Merge" }));
  await retire(() => { retiredAt = null; });
  await waitFor(() => expect(botRows()).toEqual(["chief", "merge", "older"]));

  expect((screen.getByRole("checkbox", { name: "Select Chief" }) as HTMLInputElement).checked).toBe(false);
  expect(screen.getByText("1 selected")).toBeTruthy();
  fireEvent.click(within(screen.getByRole("toolbar", { name: "Desk actions for selected bots" })).getByRole("button", { name: "Replace desks" }));
  expect(await screen.findByRole("dialog", { name: "Replace Merge’s desk" })).toBeTruthy();
  slot.lifecycle.unmount();
});
