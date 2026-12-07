/**
 * Which bot owns a thread, so Active and Find can name it, and the needs-you
 * rule a folded row counts its children by.
 *
 * Ownership follows bots-sidebar's rule: a thread is a bot's when it is bound
 * to that bot, or when its nearest bound ancestor is. Bots never own a thread
 * by project, because several bots can share a project.
 */
import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";

/** Thread id -> owning bot id, for every thread whose ancestry reaches a binding. */
export function threadOwners(
  threads: readonly PluginSidebarThread[],
  bindings: readonly { threadId: string; botId: string }[],
): Map<string, string> {
  const direct = new Map(bindings.map(({ threadId, botId }) => [threadId, botId]));
  const parentOf = new Map(threads.map((thread) => [thread.id, thread.parentThreadId]));
  const owners = new Map<string, string>();
  for (const thread of threads) {
    let cursor: string | null | undefined = thread.id;
    const seen = new Set<string>();
    while (cursor && !seen.has(cursor)) {
      seen.add(cursor);
      const owner = direct.get(cursor);
      if (owner !== undefined) {
        owners.set(thread.id, owner);
        break;
      }
      cursor = parentOf.get(cursor) ?? null;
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
