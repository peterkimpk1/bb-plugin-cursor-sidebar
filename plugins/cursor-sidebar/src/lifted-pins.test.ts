import assert from "node:assert/strict";
import { test } from "node:test";
import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import { installTestPluginRuntime } from "@get-bb/plugin-sdk/testing/app";
import { buildSections } from "./forest";

installTestPluginRuntime();
const { collectLiftedPins } = await import("./ThreadTree");

function thread(id: string, projectId: string, overrides: Partial<PluginSidebarThread> = {}): PluginSidebarThread {
  return {
    id, projectId, title: id, titleFallback: null, displayTitle: id,
    parentThreadId: null, lifecycleOwnerThreadId: null, parentNotifications: "auto",
    sourceThreadId: null, sectionId: null, originKind: null, originPluginId: null,
    providerId: "codex", status: "idle", runtimeStatus: "idle", queuedWork: "none",
    hasPendingInteraction: false,
    activity: { workflows: 0, backgroundAgents: 0, backgroundCommands: 0, planMode: 0 },
    indicator: "none", indicatorLabel: null, isUnread: false, isPinned: false,
    pinnedAt: null, pinSortKey: null, isArchived: false, archivedAt: null,
    href: `/threads/${id}`, isHidden: false, environment: null, host: null,
    createdAt: 0, updatedAt: 1, lastReadAt: null, latestAttentionAt: 0,
    ...overrides,
  };
}

function makeCtx(threads: readonly PluginSidebarThread[], expanded: readonly string[] = []) {
  return {
    threadSections: [],
    expandedParents: new Set(expanded),
    visibleById: new Map(threads.map((item) => [item.id, item])),
  } as unknown as Parameters<typeof collectLiftedPins>[1];
}

test("a collapsed parent with a pinned child is still lifted into Pinned", () => {
  const threads = [
    thread("coord", "repo"),
    thread("child", "repo", { parentThreadId: "coord", isPinned: true, pinnedAt: 100 }),
    thread("other", "repo"),
  ];
  const sections = buildSections(threads, [{ id: "repo", name: "Repo" }], () => "active", () => ({ compare: () => 0 }));

  const collapsed = collectLiftedPins(sections, makeCtx(threads, []));
  assert.deepEqual(collapsed.map((item) => item.row.thread.id), ["coord"]);

  const expanded = collectLiftedPins(sections, makeCtx(threads, ["coord"]));
  assert.deepEqual(expanded.map((item) => item.row.thread.id), ["coord", "child"]);
});

test("a pinned grandchild under collapsed ancestors lifts the family root into Pinned", () => {
  const threads = [
    thread("root", "repo"),
    thread("middle", "repo", { parentThreadId: "root" }),
    thread("grandchild", "repo", { parentThreadId: "middle", isPinned: true, pinnedAt: 100 }),
    thread("solo", "repo"),
  ];
  const sections = buildSections(threads, [{ id: "repo", name: "Repo" }], () => "active", () => ({ compare: () => 0 }));

  const lifted = collectLiftedPins(sections, makeCtx(threads, []));
  assert.deepEqual(lifted.map((item) => item.row.thread.id), ["root"]);
});
