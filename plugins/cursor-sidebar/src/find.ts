/**
 * Find's thread half: every non-archived thread whose words hold each word of
 * the query. Pure. A thread is found by what its row shows and by what a
 * person would type for it: title, project, owning bot, parent, machine,
 * branch, and task keys or slice codes written in any of those.
 */
import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import { asksYou, failedUnseen } from "./waiting";
import { isWorking } from "./activity";
import { isActivityIndicator } from "./StatusGlyph";

/** How many matches list before the rest are counted instead. */
export const FIND_LIMIT = 40;

/** What needs you first, then what runs, then what is new, then the rest. */
function urgency(thread: PluginSidebarThread): number {
  if (asksYou(thread)) return 0;
  if (failedUnseen(thread)) return 1;
  if (isWorking(thread) || isActivityIndicator(thread.indicator)) return 2;
  if (thread.isUnread) return 3;
  return 4;
}

/**
 * Words compare without case and without the punctuation that splits a code:
 * "fv42" finds "FV-42" and "OPUS-DISCORD-FV47" alike.
 */
function fold(text: string): string {
  return text.toLowerCase().replace(/[-_:]+/g, "");
}

export function findThreads(
  threads: readonly PluginSidebarThread[],
  query: string,
  wordsOf: (thread: PluginSidebarThread) => readonly (string | null | undefined)[],
): { threads: PluginSidebarThread[]; more: number } {
  const terms = query.split(/\s+/).map(fold).filter(Boolean);
  if (terms.length === 0) return { threads: [], more: 0 };
  const found = threads.filter((thread) => {
    if (thread.isArchived) return false;
    const haystack = fold(wordsOf(thread).filter(Boolean).join(" \u0000 "));
    return terms.every((term) => haystack.includes(term));
  });
  found.sort(
    (left, right) =>
      urgency(left) - urgency(right) || right.updatedAt - left.updatedAt || left.id.localeCompare(right.id),
  );
  return { threads: found.slice(0, FIND_LIMIT), more: Math.max(0, found.length - FIND_LIMIT) };
}
