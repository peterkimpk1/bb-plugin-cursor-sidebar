/**
 * The Inbox's model: every stop on the line that waits on you, by the action
 * it needs. Pure, so the order and the counts are tested without React.
 *
 * - Reply: a run asked you something and sits idle until you answer.
 * - Fix: something broke on its way: a run failed and nobody has looked, or an
 *   answer you gave never reached the thread that asked.
 * - Approve: a gate (a rollout, a production step) waits on a yes.
 * - Merge: a pull request GitHub reports as ready waits on the merge itself.
 * - Decide: a choice waits on your pick, or on you letting its default stand.
 *
 * The kinds are listed in that order because that is the order of cost: an
 * idle run burns its slot now, a broken hand-off loses work, a gate or an
 * unmerged pull request holds a finished change, and a decision has a due
 * date and a default.
 */
import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import type { MergeReady } from "./merge-ready";
import type { DecisionRow, UndeliveredAnswer } from "./server";

export const WAITING_KINDS = ["reply", "fix", "approve", "merge", "decide"] as const;
export type WaitingKind = (typeof WAITING_KINDS)[number];

export const WAITING_LABEL: Record<WaitingKind, string> = {
  reply: "Reply",
  fix: "Fix",
  approve: "Approve",
  merge: "Merge",
  decide: "Decide",
};

export type WaitingItem =
  | { kind: "reply"; id: string; thread: PluginSidebarThread }
  | { kind: "fix"; id: string; source: "run"; thread: PluginSidebarThread }
  | { kind: "fix"; id: string; source: "answer"; projectId: string; answer: UndeliveredAnswer }
  | { kind: "approve" | "decide"; id: string; projectId: string; row: DecisionRow }
  | { kind: "merge"; id: string; thread: PluginSidebarThread; request: MergeReady };

export interface DecisionSource {
  projectId: string;
  rows: readonly DecisionRow[];
  undelivered: readonly UndeliveredAnswer[];
}

/** A run that has stopped to ask you something. */
export function asksYou(thread: PluginSidebarThread): boolean {
  return !thread.isArchived && (thread.hasPendingInteraction || thread.indicator === "waiting-for-input");
}

/** A run that failed while you were away, and that you have not opened since. */
export function failedUnseen(thread: PluginSidebarThread): boolean {
  return !thread.isArchived && thread.isUnread && thread.indicator === "unread-error" && !asksYou(thread);
}

/**
 * Overdue first, then the nearest due date, then undated; a decision that
 * already went ahead with its default comes last, since the line kept moving.
 */
function decisionUrgency(row: DecisionRow): number {
  if (row.hasDefaulted) return 3;
  if (row.isOverdue) return 0;
  return row.dueDate === null ? 2 : 1;
}

function compareDecisions(left: DecisionRow, right: DecisionRow): number {
  return (
    decisionUrgency(left) - decisionUrgency(right) ||
    (left.dueDate ?? "9999").localeCompare(right.dueDate ?? "9999") ||
    left.key.localeCompare(right.key, undefined, { numeric: true })
  );
}

/**
 * Every item, in kind order. Within Reply the run that has waited longest
 * comes first (first in, first answered); within Fix, a lost answer comes
 * before a failed run, newest failure first; within Merge, the pull request
 * that has been ready longest.
 */
export function waitingItems(
  threads: readonly PluginSidebarThread[],
  decisions: readonly DecisionSource[],
  merges: readonly MergeReady[] = [],
): WaitingItem[] {
  const reply = threads
    .filter(asksYou)
    .sort((left, right) => left.updatedAt - right.updatedAt || left.id.localeCompare(right.id))
    .map((thread): WaitingItem => ({ kind: "reply", id: `thread:${thread.id}`, thread }));
  const lostAnswers = decisions.flatMap((source) =>
    source.undelivered.map(
      (answer): WaitingItem => ({ kind: "fix", id: `answer:${answer.taskId}`, source: "answer", projectId: source.projectId, answer }),
    ),
  );
  const failedRuns = threads
    .filter(failedUnseen)
    .sort((left, right) => right.updatedAt - left.updatedAt || left.id.localeCompare(right.id))
    .map((thread): WaitingItem => ({ kind: "fix", id: `thread:${thread.id}`, source: "run", thread }));
  const rows = decisions
    .flatMap((source) => source.rows.map((row) => ({ projectId: source.projectId, row })))
    .sort((left, right) => compareDecisions(left.row, right.row));
  const gates = rows.filter(({ row }) => row.kind === "approval");
  const picks = rows.filter(({ row }) => row.kind !== "approval");
  return [
    ...reply,
    ...lostAnswers,
    ...failedRuns,
    ...gates.map(({ projectId, row }): WaitingItem => ({ kind: "approve", id: `task:${row.taskId}`, projectId, row })),
    ...merges.map((request): WaitingItem => ({ kind: "merge", id: `merge:${request.environmentId}`, thread: request.thread, request })),
    ...picks.map(({ projectId, row }): WaitingItem => ({ kind: "decide", id: `task:${row.taskId}`, projectId, row })),
  ];
}

export type WaitingCounts = Record<WaitingKind, number> & { all: number; overdue: number };

export function waitingCounts(items: readonly WaitingItem[]): WaitingCounts {
  const counts: WaitingCounts = { all: items.length, overdue: 0, reply: 0, fix: 0, approve: 0, merge: 0, decide: 0 };
  for (const item of items) {
    counts[item.kind] += 1;
    if ((item.kind === "approve" || item.kind === "decide") && item.row.isOverdue && !item.row.hasDefaulted) counts.overdue += 1;
  }
  return counts;
}

/** The filter to show: the one picked while it still has items, else all. */
export function shownKind(picked: WaitingKind | null, counts: WaitingCounts): WaitingKind | null {
  return picked !== null && counts[picked] > 0 ? picked : null;
}
