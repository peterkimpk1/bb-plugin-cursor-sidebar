import { fireEvent, screen, waitFor } from "@testing-library/react";
import { expect, test } from "vitest";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { loadPluginApp, renderSlot, type PluginRpcTestHandlers } from "@get-bb/plugin-sdk/testing/app";
import type { PluginSidebarThread, PluginThreadListProps } from "@get-bb/plugin-sdk/app";
import plugin, { sidebarViewSchema, type BotsListResult, type cursorSidebarRpcContract } from "../src/server";
import { DEFAULT_SIDEBAR_VIEW } from "../src/sidebar-view";

const HOUR = 3_600_000;
const RUNNING = { workflows: 0, backgroundAgents: 1, backgroundCommands: 0, planMode: 0, goals: 0 };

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
 * Bots Sidebar's whole `bots_list` answer, as the plugin server receives it, with every field
 * this plugin no longer reads. Chief is retired, and its desk sits under Merge's desk, as it does live.
 */
const upstream = {
  bots: [
    {
      id: "merge", name: "Merge", role: "Merge queue", avatar: { color: "#448844", shape: "round" },
      mainThreadId: "Desk A", threadOrder: ["Desk A"], linkedProjectIds: ["npi"], retiredAt: null,
      launchPreset: null, settings: { desk: { providerId: "codex", model: "gpt-6.2-sol", reasoningLevel: "high" } },
    },
    { id: "chief", name: "Chief", role: "Chief of staff", avatar: { color: "#225588" }, mainThreadId: "Desk B", retiredAt: "2026-12-07T19:37:11.472Z", soul: "kept out" },
  ],
  threadBindings: [
    { botId: "merge", threadId: "Desk A" },
    { botId: "chief", threadId: "Desk B" },
  ],
  personalProjectId: "personal",
  projectOwners: [{ projectId: "npi", botId: "merge" }],
};

/**
 * A fake bb.sdk.plugins.callRpc. Only Bots Sidebar's `bots_list` answers, parsed with the caller's
 * schema as the SDK does; any other plugin or method fails, as it would in BB.
 */
const bridge = async ({ pluginId, method, input, outputSchema }: {
  pluginId: string; method: string; input: unknown; outputSchema: { parse(value: unknown): unknown };
}) => {
  if (pluginId !== "bots-sidebar" || method !== "bots_list" || input !== null) {
    throw new Error(`No RPC ${pluginId}.${method} for ${JSON.stringify(input)}`);
  }
  return outputSchema.parse(structuredClone(upstream));
};

test("Active and Find name each thread's nearest bound bot, read through the server from Bots Sidebar's whole bots_list answer", async () => {
  const host = createFakePluginHost({ pluginId: "cursor-sidebar", sdk: { plugins: { callRpc: bridge } } as never });
  plugin(host.bb);
  // The server passes on each bot's id and name and the bindings, and nothing else.
  const answer = (await host.harness.callRpc("botsList", {})) as BotsListResult;
  expect(answer).toEqual({
    available: true, reason: null,
    bots: [{ id: "merge", name: "Merge" }, { id: "chief", name: "Chief" }],
    threadBindings: upstream.threadBindings,
  });

  const app = await loadPluginApp(() => import("../app"));
  const rpc = {
    sidebarView: () => ({ view: { ...DEFAULT_SIDEBAR_VIEW, groupBy: "updated" as const } }),
    setSidebarView: ({ view }) => ({ view: sidebarViewSchema.parse(view) }),
    botsList: () => host.harness.callRpc("botsList", {}) as Promise<BotsListResult>,
    primaryHost: () => ({ hostId: "mini" }),
    listProjectIcons: () => ({ icons: [] }),
    listWorkspaces: () => ({ workspaces: [] }),
    listThreadSections: () => ({ sections: [] }),
    listThreadOrders: () => ({ orders: [] }),
  } satisfies Partial<PluginRpcTestHandlers<typeof cursorSidebarRpcContract>>;
  const slot = renderSlot<PluginThreadListProps, Pick<typeof cursorSidebarRpcContract, keyof typeof rpc>>(app.threadLists[0]!, {
    activeThreadId: null, activeProjectId: "npi", isCompactViewport: false, searchQuery: "", onNavigate: () => {},
    Original: () => null,
  }, {
    rpc,
    sidebarThreads: {
      projects: [{ id: "npi", name: "NPI Manager", isPersonal: false }],
      threads: [
        thread("Desk A"),
        thread("Desk B", { parentThreadId: "Desk A" }),
        thread("Audit run", { parentThreadId: "Desk B", activity: RUNNING, updatedAt: Date.now() - HOUR }),
        thread("Merge step", { parentThreadId: "Desk A", activity: RUNNING, updatedAt: Date.now() - HOUR }),
        thread("Loose run", { activity: RUNNING, updatedAt: Date.now() - HOUR }),
      ],
    },
  });
  const list = () => document.querySelector<HTMLElement>("[data-sidebar-list]")!;
  const info = (id: string) => list().querySelector(`[data-thread-row-id="${id}"] .cs-thread-info`)?.getAttribute("aria-label") ?? null;

  // Active: the nearest bound ancestor owns a thread, so Chief, retired, still owns its work under Merge's desk.
  fireEvent.click(await screen.findByRole("button", { name: /^Active:/ }));
  await waitFor(() => expect(info("Audit run")).toBe("Chief · NPI Manager · ↳ Desk B"));
  expect(info("Merge step")).toBe("Merge · NPI Manager · ↳ Desk A");
  expect(info("Loose run")).toBe("NPI Manager");

  // Find matches a thread by its owner's name.
  fireEvent.click(screen.getByRole("button", { name: /^Active:/ }));
  fireEvent.change(screen.getByRole("searchbox", { name: "Find a thread" }), { target: { value: "chief" } });
  const found = () => Array.from(list().querySelectorAll("[data-search-view] [data-thread-row-id]"), (row) => row.getAttribute("data-thread-row-id")).sort();
  await waitFor(() => expect(found()).toEqual(["Audit run", "Desk B"]));
  slot.lifecycle.unmount();
});
