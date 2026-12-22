/**
 * The way back from BB Tasks to the Inbox item that opened it. The Tasks page
 * belongs to another plugin, so this follows the window's address: going from
 * an Inbox item to Tasks remembers the item, and leaving Tasks forgets it.
 */
import { parseInboxRoute } from "./inbox-model";
import { INBOX_PANEL } from "./inbox-open";
import type { WaitingKind } from "./waiting";

export interface InboxReturn {
  path: string;
  /** The Inbox item Tasks was opened from; null anywhere else. */
  itemId: string | null;
}

const inTasks = (path: string) => path === "/plugins/tasks" || path.startsWith("/plugins/tasks/");

function inboxItemAt(path: string, pluginId: string): string | null {
  const base = `/plugins/${pluginId}/${INBOX_PANEL}/`;
  if (!path.startsWith(base)) return null;
  const route = parseInboxRoute(path.slice(base.length));
  return route.page === "item" ? route.id : null;
}

/** Where the way back leads after the window moves to `path`. */
export function followPath(current: InboxReturn, path: string, pluginId: string): InboxReturn {
  if (path === current.path) return current;
  if (!inTasks(path)) return { path, itemId: null };
  // From one task to another the way back stays the same.
  return { path, itemId: inTasks(current.path) ? current.itemId : inboxItemAt(current.path, pluginId) };
}

export function returnLabel(kind: WaitingKind | null): string {
  if (kind === "approve") return "Back to approval";
  if (kind === "decide") return "Back to decision";
  return "Back to the Inbox item";
}

/** The kind of the Inbox item last on screen, which names the way back to it. */
let lastItem: { id: string; kind: WaitingKind } | null = null;
export function rememberInboxItem(id: string, kind: WaitingKind): void {
  lastItem = { id, kind };
}
export function rememberedKind(id: string): WaitingKind | null {
  return lastItem?.id === id ? lastItem.kind : null;
}

/** Calls `onPath` when the window's address changes. BB has no hook for it, so older browsers are polled. */
export function watchPath(onPath: (path: string) => void): () => void {
  const read = () => onPath(window.location.pathname);
  const navigation = (window as { navigation?: EventTarget }).navigation;
  if (navigation !== undefined) {
    navigation.addEventListener("currententrychange", read);
    return () => navigation.removeEventListener("currententrychange", read);
  }
  const timer = window.setInterval(read, 400);
  return () => window.clearInterval(timer);
}
