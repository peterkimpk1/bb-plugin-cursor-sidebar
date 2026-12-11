/**
 * Which bot owns a thread, so Active and Find can name it, and the needs-you
 * rule a folded row counts its children by.
 *
 * Ownership follows bots-sidebar's rule: a thread is a bot's when it is bound
 * to that bot, else through its parent, then its fork source. Bots never own a
 * thread by project, because several bots can share a project.
 */
import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";

type ThreadBot = { threadId: string; botId: string };

/**
 * Thread id -> owning bot id. Walks parent links, which this feed has fresh.
 * BB's feed carries no fork source, so at a fork, or at a thread whose parent
 * the feed lacks, the walk takes bots-sidebar's resolved owner (`resolved`)
 * when it has one. Without it, the walk follows parent links only.
 */
export function threadOwners(
  threads: readonly PluginSidebarThread[],
  bindings: readonly ThreadBot[],
  resolved?: readonly ThreadBot[] | null,
): Map<string, string> {
  const direct = new Map(bindings.map(({ threadId, botId }) => [threadId, botId]));
  const resolvedOwner = new Map((resolved ?? []).map(({ threadId, botId }) => [threadId, botId]));
  const byId = new Map(threads.map((thread) => [thread.id, thread]));
  const ownerAt = (id: string): string | undefined => {
    const bound = direct.get(id);
    if (bound !== undefined) return bound;
    const row = byId.get(id);
    const linksRunOut = row === undefined || row.originKind === "fork" || !byId.has(row.parentThreadId ?? "");
    return linksRunOut ? resolvedOwner.get(id) : undefined;
  };
  const owners = new Map<string, string>();
  for (const thread of threads) {
    let cursor: string | null | undefined = thread.id;
    const seen = new Set<string>();
    while (cursor && !seen.has(cursor)) {
      seen.add(cursor);
      const owner = ownerAt(cursor);
      if (owner !== undefined) {
        owners.set(thread.id, owner);
        break;
      }
      cursor = byId.get(cursor)?.parentThreadId ?? null;
    }
  }
  return owners;
}

/** True when a thread is asking for the user: a raised hand or an unread failure. */
export function needsYou(thread: PluginSidebarThread): boolean {
  return (
    thread.hasPendingInteraction ||
    thread.indicator === "waiting-for-input" ||
    (thread.isUnread && thread.indicator === "unread-error")
  );
}
