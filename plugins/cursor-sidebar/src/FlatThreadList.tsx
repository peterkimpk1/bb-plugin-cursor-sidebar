import { useMemo } from "react";
import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import { AnimatedList } from "./AnimatedList";
import type { ProjectSectionData } from "./forest";
import { ThreadRow, type TreeContext } from "./ThreadTree";

/**
 * Threads listed away from their tree, one row each and no folding: Find's
 * matches and the Inbox's runs. Each row speaks for itself, so its status is
 * its own and its second line says where it lives (`contextOf`).
 */
export function FlatThreadList({
  id,
  threads,
  ctx,
  contextOf,
}: {
  /** Stable per list, so React keeps rows when the list changes. */
  id: string;
  threads: readonly PluginSidebarThread[];
  /** A context whose rows speak only for themselves: no subtree status, no drag. */
  ctx: TreeContext;
  contextOf: (thread: PluginSidebarThread) => string | null;
}) {
  const section = useMemo<ProjectSectionData>(
    () => ({
      id: `flat-${id}`,
      name: id,
      known: true,
      personal: false,
      members: threads,
      forest: { parent: new Map(), children: new Map() },
      shelfById: new Map(threads.map((thread) => [thread.id, "active" as const])),
      byShelf: { active: threads, settled: [] },
      scopeIds: new Map(),
    }),
    [id, threads],
  );
  const inShelf = useMemo(() => new Set(threads.map((thread) => thread.id)), [threads]);
  return (
    <AnimatedList className="flex flex-col">
      {threads.map((thread) => (
        <ThreadRow
          key={thread.id}
          row={{ thread, depth: 0, guides: [] }}
          section={section}
          shelf="active"
          inShelf={inShelf}
          ctx={ctx}
          rootPinned={(ctx.rawById.get(thread.id) ?? thread).isPinned}
          inFolderId={null}
          context={contextOf(thread)}
        />
      ))}
    </AnimatedList>
  );
}

/** "Merge · npi-manager · ↳ Parent title": who owns it, where it lives, what started it. */
export function flatContext(parts: { botName: string | null; projectName: string | null; parentTitle: string | null }): string {
  return [parts.botName, parts.projectName, parts.parentTitle === null ? null : `↳ ${parts.parentTitle}`]
    .filter((part): part is string => part !== null && part.trim().length > 0)
    .join(" · ");
}
