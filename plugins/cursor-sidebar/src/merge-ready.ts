/**
 * Pull requests GitHub reports as ready to merge, one per environment, each
 * with the thread that owns the branch. The Inbox lists them under Merge.
 *
 * GitHub PR Status decides what "ready" means (open, mergeable, checks and
 * review satisfied): this file only reads its `attention` and leaves out a
 * pull request that is already set to merge on its own or sits in a merge queue.
 */
import { useMemo } from "react";
import { experimental_useRpcKeyedQuery, type PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import { environmentTargets, GITHUB_PR_STATUS_PLUGIN, githubPrStatus, uniqueEnvironmentIds, type GitHubStatusRow } from "./change-requests";
import { useDismissedMerges } from "./useDismissedMerges";

export interface MergeReady {
  environmentId: string;
  /** The thread to show for it: the branch's root thread when there is one, else the newest. */
  thread: PluginSidebarThread;
  number: number;
  title: string;
  url: string;
  baseRefName: string | null;
  headRefName: string | null;
  /** "12 of 12 checks passed", or what GitHub says about a pull request with none. */
  checks: string;
  review: string | null;
  updatedAt: number;
}

const REVIEW_LABEL: Record<string, string> = {
  approved: "Approved",
  review_required: "Review required",
  review_requested: "Review requested",
  changes_requested: "Changes requested",
};

function checksLabel(checks: Extract<GitHubStatusRow, { outcome: "available" }>["pullRequest"]["checks"]): string {
  if (checks == null || checks.state === "no_checks") return "No checks";
  if (checks.state === "passing") {
    return checks.totalCount === undefined ? "Checks passed" : `${checks.passedCount ?? checks.totalCount} of ${checks.totalCount} checks passed`;
  }
  return `Checks ${checks.state}`;
}

/** The thread that speaks for an environment: a root thread first, then the latest to change. */
function ownerOf(threads: readonly PluginSidebarThread[]): PluginSidebarThread | undefined {
  return [...threads].sort(
    (left, right) =>
      Number(left.parentThreadId !== null) - Number(right.parentThreadId !== null) ||
      right.updatedAt - left.updatedAt ||
      left.id.localeCompare(right.id),
  )[0];
}

/** Pure: which environments have a pull request to merge, oldest update first. */
export function mergeReady(
  threads: readonly PluginSidebarThread[],
  rows: Readonly<Record<string, GitHubStatusRow | undefined>> | undefined,
  dismissed: ReadonlySet<string> = new Set(),
): MergeReady[] {
  if (rows === undefined) return [];
  const byEnvironment = new Map<string, PluginSidebarThread[]>();
  for (const thread of threads) {
    const environmentId = thread.environment?.id;
    if (!environmentId || thread.isArchived) continue;
    const list = byEnvironment.get(environmentId);
    if (list === undefined) byEnvironment.set(environmentId, [thread]);
    else list.push(thread);
  }
  const ready: MergeReady[] = [];
  for (const [environmentId, owners] of byEnvironment) {
    const row = rows[environmentId];
    if (row === undefined || row.outcome !== "available") continue;
    const pr = row.pullRequest;
    if (pr.state !== "open" || pr.attention !== "ready_to_merge" || pr.autoMerge === true || pr.inMergeQueue === true || dismissed.has(pr.url)) continue;
    const thread = ownerOf(owners);
    if (thread === undefined) continue;
    const updated = pr.updatedAt === undefined ? Number.NaN : Date.parse(pr.updatedAt);
    ready.push({
      environmentId,
      thread,
      number: pr.number,
      title: pr.title,
      url: pr.url,
      baseRefName: pr.baseRefName ?? null,
      headRefName: pr.headRefName ?? thread.environment?.branchName ?? null,
      checks: checksLabel(pr.checks),
      review: pr.review == null ? null : (REVIEW_LABEL[pr.review.state] ?? null),
      updatedAt: Number.isNaN(updated) ? thread.updatedAt : updated,
    });
  }
  return ready.sort((left, right) => left.updatedAt - right.updatedAt || left.number - right.number);
}

/** The ready pull requests of these threads' environments, a way to read one again after a merge, and a way to dismiss one from the Inbox. */
export function useMergeReady(threads: readonly PluginSidebarThread[], enabled = true): { ready: MergeReady[]; refetch: (environmentId: string) => void; dismiss: (url: string) => Promise<void> } {
  const targets = useMemo(() => environmentTargets(threads.filter((thread) => !thread.isArchived)), [threads]);
  const signature = uniqueEnvironmentIds(targets).join("\u0000");
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const keys = useMemo(() => uniqueEnvironmentIds(targets), [signature]);
  const on = enabled && keys.length > 0;
  const dismissed = useDismissedMerges(on);
  const github = experimental_useRpcKeyedQuery({
    pluginId: GITHUB_PR_STATUS_PLUGIN,
    contract: githubPrStatus,
    method: "pullRequests",
    keys,
    enabled: on,
  });
  const { data, refetchKeys } = github;
  const ready = useMemo(() => (on ? mergeReady(threads, data, dismissed.urls) : []), [data, dismissed.urls, on, threads]);
  return useMemo(() => ({ ready, refetch: (environmentId: string) => void refetchKeys([environmentId]), dismiss: dismissed.dismiss }), [dismissed.dismiss, ready, refetchKeys]);
}
