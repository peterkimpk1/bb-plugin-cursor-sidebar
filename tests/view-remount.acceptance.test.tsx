import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, test } from "vitest";
import { loadPluginApp, renderSlot, type PluginRpcTestHandlers } from "@get-bb/plugin-sdk/testing/app";
import type { PluginSidebarThread, PluginThreadListProps } from "@get-bb/plugin-sdk/app";
import type { BotsListResult, SidebarView, cursorSidebarRpcContract } from "../src/server";
import { sidebarViewSchema } from "../src/server";
import { DEFAULT_SIDEBAR_VIEW } from "../src/sidebar-view";

const sidebarList = () => document.querySelector<HTMLElement>("[data-sidebar-list]")!;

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
  available: true, reason: null,
  bots: [{ id: "builder", name: "Builder" }],
  threadBindings: [{ botId: "builder", threadId: "Building the plugin" }],
  threadOwners: null,
};

async function mount(initialView: SidebarView) {
  const app = await loadPluginApp(() => import("../app"));
  expect(app.threadLists.map(({ id, title }) => ({ id, title }))).toEqual([
    { id: "cursor-sidebar", title: "Cursor Sidebar" },
  ]);
  let savedView = initialView;
  const rpc = {
    sidebarView: () => ({ view: savedView }),
    setSidebarView: ({ view }) => { savedView = sidebarViewSchema.parse(view); return { view: savedView }; },
    botsList: () => bots,
    primaryHost: () => ({ hostId: "mini" }),
    listProjectIcons: () => ({ icons: [] }),
    listWorkspaces: () => ({ workspaces: [{ environmentId: "checkout", path: "/fixture/npi", name: "Fixture checkout", hostId: "laptop" }] }),
    listThreadSections: () => ({ sections: [{ id: "follow-up", name: "Follow up" }] }),
    listThreadOrders: () => ({ orders: [] }),
  } satisfies Partial<PluginRpcTestHandlers<typeof cursorSidebarRpcContract>>;
  const slot = renderSlot<PluginThreadListProps, Pick<typeof cursorSidebarRpcContract, keyof typeof rpc>>(app.threadLists[0]!, {
    activeThreadId: "Chosen conversation", activeProjectId: "npi",
    isCompactViewport: false, searchQuery: "", onNavigate: () => {},
    Original: () => <p>BB's default thread list must not replace the Cursor view</p>,
  }, {
    rpc,
    sidebarThreads: {
      projects: [
        { id: "npi", name: "NPI Manager", isPersonal: false },
        { id: "other", name: "Other project", isPersonal: false },
        { id: "personal", name: "Personal", isPersonal: true },
      ],
      threads: [
        thread("Pinned conversation", { isPinned: true }),
        thread("Chosen conversation", {
          environment: { id: "checkout", name: "Fixture checkout", branchName: "hidden-branch", workspaceDisplayKind: "other" },
          host: { id: "laptop", name: "Fixture laptop" },
        }),
        thread("Child conversation", { parentThreadId: "Chosen conversation", originKind: "fork" }),
        thread("Hidden in folded project", { projectId: "other" }),
        thread("Filed conversation", { projectId: "personal", sectionId: "follow-up" }),
        thread("Loose conversation", { projectId: "personal" }),
        thread("Building the plugin", {
          updatedAt: Date.now() - 60_000,
          activity: { workflows: 1, backgroundAgents: 0, backgroundCommands: 0, planMode: 0, goals: 0 },
        }),
      ],
    },
  });
  return { slot, savedView: () => savedView };
}

const list = () => sidebarList();

test("Active on and off, and a search and back, each replace the list, name it for what it shows, and keep Peter's Cursor view", async () => {
  const { slot, savedView } = await mount({
    ...DEFAULT_SIDEBAR_VIEW, groupBy: "status", sortConversationsBy: "status",
    show: { updated: false, environment: false, model: false, host: false, pr: false, discord: false },
  });

  // Select Projects through the real Cursor view menu, starting from a
  // different saved grouping. A label-only substitute for this list fails.
  await waitFor(() => expect(screen.getByRole("button", { name: "Customize sidebar view" })).toBeTruthy());
  fireEvent.keyDown(screen.getByRole("button", { name: "Customize sidebar view" }), { key: "ArrowDown" });
  fireEvent.keyDown(await screen.findByRole("menuitem", { name: /^Grouping/ }), { key: "ArrowRight" });
  fireEvent.click(await screen.findByRole("menuitemradio", { name: "Projects" }));
  fireEvent.keyDown(screen.getAllByRole("menu").at(-1)!, { key: "Escape" });
  await waitFor(() => expect(savedView().groupBy).toBe("workspace"));
  const chosenView = structuredClone(savedView());
  fireEvent.click(screen.getByRole("button", { name: "Expand NPI Manager" }));
  fireEvent.click(screen.getByRole("button", { name: "Expand Threads" }));
  fireEvent.click(screen.getByRole("button", { name: "Show 1 child thread" }));
  await screen.findByRole("link", { name: "Child conversation" });

  function assertThreads() {
    const panel = list();
    expect(panel.closest("[data-cursor-sidebar-root]")).not.toBeNull();
    expect(screen.queryByText("BB's default thread list must not replace the Cursor view")).toBeNull();
    expect(within(panel).getByRole("button", { name: "Collapse Projects" })).toBeTruthy();
    expect(within(panel).getByRole("button", { name: "Collapse Threads" })).toBeTruthy();
    expect(within(panel).getByRole("button", { name: "Collapse NPI Manager" })).toBeTruthy();
    expect(within(panel).getByRole("button", { name: "Expand Other project" })).toBeTruthy();
    expect(within(panel).getByRole("button", { name: "Hide 1 child thread" })).toBeTruthy();
    expect(within(panel).getByRole("link", { name: "Chosen conversation, selected" }).getAttribute("aria-current")).toBe("true");
    for (const name of ["Pinned conversation", "Child conversation", "Filed conversation", "Loose conversation"]) {
      expect(within(panel).getByRole("link", { name })).toBeTruthy();
    }
    expect(within(panel).queryByRole("link", { name: "Hidden in folded project" })).toBeNull();
    expect(panel.querySelector('[aria-label="Follow up"]')).not.toBeNull();
    expect(savedView()).toEqual(chosenView);
    expect(panel.querySelector(".cs-thread-info")).toBeNull();
    return panel;
  }

  const threadRows = () => Array.from(list().querySelectorAll("[data-sidebar-thread-id]"), (row) => row.getAttribute("data-sidebar-thread-id"));
  assertThreads();
  // The list is a region named for what it shows.
  expect(screen.getByRole("region", { name: "Thread list" })).toBe(list());
  const chosenRows = threadRows();
  expect(chosenRows.indexOf("Building the plugin")).toBeLessThan(chosenRows.indexOf("Chosen conversation"));

  // Active replaces the thread list; turning it off brings the same view back.
  const activeChip = () => screen.getByRole("button", { name: /^Active:/ });
  fireEvent.click(activeChip());
  await waitFor(() => expect(list().querySelector("[data-active-view]")).not.toBeNull());
  expect(screen.getByRole("region", { name: "Active threads" })).toBe(list());
  expect(screen.queryByRole("region", { name: "Thread list" })).toBeNull();
  fireEvent.click(activeChip());
  await waitFor(() => expect(list().querySelector("[data-active-view]")).toBeNull());
  assertThreads();
  expect(screen.getByRole("region", { name: "Thread list" })).toBe(list());
  expect(threadRows()).toEqual(chosenRows);

  // So does a search, and clearing it.
  const box = screen.getByRole("searchbox", { name: "Find a thread" });
  fireEvent.change(box, { target: { value: "Loose" } });
  await waitFor(() => expect(list().querySelector("[data-search-view]")).not.toBeNull());
  expect(screen.getByRole("region", { name: "Find results" })).toBe(list());
  fireEvent.change(box, { target: { value: "" } });
  await waitFor(() => expect(list().querySelector("[data-search-view]")).toBeNull());
  assertThreads();
  expect(threadRows()).toEqual(chosenRows);
  expect(slot.inspection.sidebarActionCalls).toEqual([]);
  slot.lifecycle.unmount();
});

test("a window last left on the Bots tab opens on the thread list, and no tab switch is drawn", async () => {
  // The key the Threads | Bots switch saved its choice under.
  window.sessionStorage.setItem("bb-plugin-cursor-sidebar:sidebar-tab:v1", "bots");
  window.localStorage.setItem("bb-plugin-cursor-sidebar:sidebar-tab:v1", "bots");
  const { slot } = await mount({ ...DEFAULT_SIDEBAR_VIEW, groupBy: "updated" });

  await waitFor(() => expect(within(list()).getByRole("link", { name: "Loose conversation" })).toBeTruthy());
  expect(screen.queryByRole("tablist")).toBeNull();
  expect(screen.queryByRole("tab")).toBeNull();
  expect(screen.queryByText("Bots")).toBeNull();
  expect(list().querySelector("[data-bot-row]")).toBeNull();
  // Active and Find still name the owning bot.
  fireEvent.click(screen.getByRole("button", { name: /^Active:/ }));
  await waitFor(() =>
    expect(list().querySelector('[data-thread-row-id="Building the plugin"] .cs-thread-info')?.getAttribute("aria-label")).toMatch(/^Builder · /),
  );
  slot.lifecycle.unmount();
});
