import { fireEvent, screen, waitFor } from "@testing-library/react";
import { expect, test } from "vitest";
import { loadPluginApp, renderSlot, type PluginRpcTestHandlers } from "@get-bb/plugin-sdk/testing/app";
import type { PluginSidebarThread, PluginThreadListProps } from "@get-bb/plugin-sdk/app";
import { sidebarViewSchema, type BotsListResult, type cursorSidebarRpcContract } from "../src/server";
import { DEFAULT_SIDEBAR_VIEW } from "../src/sidebar-view";

function thread(id: string, overrides: Partial<PluginSidebarThread> = {}): PluginSidebarThread {
  return {
    id, title: id, titleFallback: null, projectId: "npi", parentThreadId: null,
    sectionId: null, originKind: null, originPluginId: null, providerId: "codex",
    hasPendingInteraction: false,
    activity: { workflows: 0, backgroundAgents: 0, backgroundCommands: 0, planMode: 0, goals: 0 },
    indicator: "none", indicatorLabel: null, isUnread: false, isPinned: false,
    isArchived: false, environment: null, host: null,
    createdAt: Date.now(), updatedAt: Date.now(), lastReadAt: null, latestAttentionAt: 0,
    ...overrides,
  };
}

const bots: BotsListResult = {
  available: true, reason: null, personalProjectId: "personal", projectOwners: [],
  bots: [
    { id: "chief", name: "Chief", role: "Chief of staff", avatar: { color: "#225588" }, mainThreadId: "Chief desk", retiredAt: "2026-12-07T16:00:00.000Z" },
    { id: "merge", name: "Merge", role: "Merge queue", avatar: { color: "#448844" }, mainThreadId: "Merge desk", retiredAt: null },
    // A bots-sidebar from before retirement existed sends no retiredAt.
    { id: "older", name: "Older", role: "Old record", avatar: { color: "#884422" } },
  ],
  threadBindings: [
    { botId: "chief", threadId: "Chief desk" },
    { botId: "merge", threadId: "Merge desk" },
  ],
};

test("a bot Bots Sidebar retired has no row in the Bots tab, and its conversations stay in Threads", async () => {
  const app = await loadPluginApp(() => import("../app"));
  const rpc = {
    sidebarView: () => ({ view: { ...DEFAULT_SIDEBAR_VIEW, groupBy: "updated" as const } }),
    setSidebarView: ({ view }) => ({ view: sidebarViewSchema.parse(view) }),
    botsList: () => bots,
    botsAvatars: () => ({ avatars: {} }),
    botsDeskStatus: () => ({ available: false, bots: [] }),
    primaryHost: () => ({ hostId: "mini" }),
    listProjectIcons: () => ({ icons: [] }),
    listWorkspaces: () => ({ workspaces: [] }),
    listThreadSections: () => ({ sections: [] }),
    listThreadOrders: () => ({ orders: [] }),
    threadRuns: ({ threads: asked }) => ({ runs: asked.map(({ threadId }) => ({ threadId, model: null, modelLabel: null, reasoningLevel: null, turnStartedAt: null })) }),
  } as Partial<PluginRpcTestHandlers<typeof cursorSidebarRpcContract>> as PluginRpcTestHandlers<typeof cursorSidebarRpcContract>;
  const slot = renderSlot<PluginThreadListProps, typeof cursorSidebarRpcContract>(app.threadLists[0]!, {
    activeThreadId: null, activeProjectId: "npi", isCompactViewport: false, searchQuery: "", onNavigate: () => {},
    Original: () => null,
  }, {
    rpc,
    sidebarThreads: {
      projects: [{ id: "npi", name: "NPI Manager", isPersonal: false }],
      threads: [thread("Chief desk"), thread("Merge desk")],
    },
  });

  fireEvent.click(await screen.findByRole("tab", { name: "Bots" }));
  const panel = await screen.findByRole("tabpanel", { name: "Bots" });
  await waitFor(() => expect(panel.querySelectorAll("[data-bot-row]")).toHaveLength(2));
  expect(Array.from(panel.querySelectorAll("[data-bot-row]"), (row) => row.getAttribute("data-bot-row"))).toEqual(["merge", "older"]);

  fireEvent.click(screen.getByRole("tab", { name: "Threads" }));
  await waitFor(() => expect(screen.getByRole("link", { name: "Chief desk" })).toBeTruthy());
  slot.lifecycle.unmount();
});
