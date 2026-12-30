/**
 * The Inbox as a BB nav panel: the page in the main window, its count on the
 * navigation entry, and its breadcrumb in the title bar. This file is the
 * wiring to BB; the page itself is `InboxPage`, which knows nothing of the SDK.
 */
import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { toast } from "sonner";
import {
  experimental_usePluginId as usePluginId,
  experimental_useSidebarThreads as useSidebarThreads,
  Markdown,
  ThreadChat,
  useBbNavigate,
  useRpc,
  useSdk,
  type ExperimentalBadge,
  type ExperimentalPageTitle,
  type PluginNavPanelProps,
  type PluginSidebarThread,
} from "@get-bb/plugin-sdk/app";
import { useMediaQuery } from "@/components/ui/hooks/use-media-query";
import { useFindChromeMount } from "./find-chrome";
import { visibleInboxThreads } from "./inbox";
import { firstAsk, INBOX_NARROW_QUERY, inboxRoutePath, itemLine, parseInboxRoute } from "./inbox-model";
import { INBOX_PANEL } from "./inbox-open";
import { rememberInboxItem } from "./inbox-return";
import { InboxPage, type InboxHost } from "./InboxPage";
import { useMergeReady } from "./merge-ready";
import { ProviderMark } from "./ProviderMark";
import type { cursorSidebarRpcContract } from "./server";
import { uploadShots } from "./task-screenshots";
import { useDecisions } from "./useDecisions";
import { useInboxAuto } from "./useInboxAuto";
import { WAITING_LABEL, waitingCounts, waitingItems, type WaitingKind } from "./waiting";

/** Threads the Inbox may list: not archived, and not a plugin's hidden helper. */
function listed(threads: readonly PluginSidebarThread[]): PluginSidebarThread[] {
  return visibleInboxThreads(threads).filter((thread) => !thread.isHidden);
}

/**
 * Everything that waits on you, from BB's thread list, Opsdesk's decisions and
 * GitHub PR Status. `watching` is true while the list is on screen, which
 * reads decisions more often.
 */
export function useInboxItems(watching: boolean) {
  const sidebar = useSidebarThreads();
  const threads = useMemo(() => listed(sidebar.threads), [sidebar.threads]);
  const decisions = useDecisions(watching);
  const merges = useMergeReady(threads);
  const sources = decisions.state.status === "ready" ? decisions.state.projects : null;
  const items = useMemo(() => waitingItems(threads, sources ?? [], merges.ready), [merges.ready, sources, threads]);
  return { items, decisions, refetchMerge: merges.refetch, dismissMerge: merges.dismiss, threadsLoading: sidebar.status === "loading", projects: sidebar.projects };
}

// The open item's title and kind, for the title bar's breadcrumb. The page works
// them out from its own data, so the breadcrumb hook reads them here instead of
// reading the Inbox a second time.
type OpenItem = { title: string; kind: WaitingKind };
let openItem: OpenItem | null = null;
const openItemListeners = new Set<() => void>();
function publishOpenItem(next: OpenItem | null) {
  if (openItem?.title === next?.title && openItem?.kind === next?.kind) return;
  openItem = next;
  for (const notify of openItemListeners) notify();
}
const subscribeOpenItem = (listener: () => void) => {
  openItemListeners.add(listener);
  return () => openItemListeners.delete(listener);
};
const readOpenItem = () => openItem;

/** Grows with its messages: the item page scrolls it together with the ask. */
function InboxChat({ threadId }: { threadId: string }) {
  return <ThreadChat threadId={threadId} variant="timeline" layout="document" />;
}

export function InboxPanel({ subPath }: PluginNavPanelProps) {
  const route = useMemo(() => parseInboxRoute(subPath), [subPath]);
  const { items, decisions, refetchMerge, dismissMerge, threadsLoading, projects } = useInboxItems(route.page === "list");
  // An answer Auto gave leaves the list now, not at the next poll.
  const { refresh } = decisions;
  const auto = useInboxAuto(useCallback(() => void refresh(true), [refresh]));
  useFindChromeMount("inboxPanels");

  const sdk = useSdk();
  const rpc = useRpc<typeof cursorSidebarRpcContract>();
  const navigate = useBbNavigate();
  const projectNames = useMemo(() => new Map(projects.map((project) => [project.id, project.name])), [projects]);
  // The host object is built once and reads the latest of everything through
  // this ref, so the page's effects do not re-run on every render.
  const live = useRef({ sdk, rpc, navigate, projectNames, refetchMerge, dismissMerge });
  live.current = { sdk, rpc, navigate, projectNames, refetchMerge, dismissMerge };

  const host = useMemo<InboxHost>(
    () => ({
      go: (target, options) =>
        live.current.navigate.toPluginPanel(INBOX_PANEL, { subPath: inboxRoutePath(target), ...(options?.replace ? { replace: true } : {}) }),
      openThread: (threadId) => live.current.navigate.toThread(threadId),
      openUrl: (url) => {
        live.current.navigate.openUrl(url);
      },
      // The same route Opsdesk links to.
      taskHref: (taskKey) => `/plugins/tasks/tasks/task/${encodeURIComponent(taskKey)}`,
      Chat: InboxChat,
      Markdown,
      ProviderMark,
      projectName: (projectId) => live.current.projectNames.get(projectId) ?? null,
      asks: async (threadId) => firstAsk(await live.current.sdk.threads.interactions.list({ threadId })),
      resolveAsk: async (threadId, interactionId, resolution) => {
        await live.current.sdk.threads.interactions.resolve({ threadId, interactionId, resolution });
      },
      // The person's own message, through BB's thread send: BB decides whether
      // it starts a turn, steers the running one or queues.
      sendMessage: async (threadId, text) => {
        await live.current.sdk.threads.send({ threadId, input: [{ type: "text", text, mentions: [] }], mode: "auto" });
      },
      retryRun: async (threadId) => {
        await live.current.sdk.threads.retry({ threadId });
      },
      markSeen: async (threadId) => {
        await live.current.sdk.threads.markRead({ threadId });
      },
      answers: () => live.current.rpc.call("inboxAnswers", {}),
      attachShots: uploadShots,
      merge: async (environmentId, method) => {
        const result = await live.current.rpc.call("mergePullRequest", { environmentId, method });
        if (!result.ok) throw new Error(result.error ?? "GitHub PR Status did not merge the pull request.");
        live.current.refetchMerge(environmentId);
      },
      dismissMerge: (url) => live.current.dismissMerge(url),
      notify: (tone, title, description) => {
        toast[tone](title, description === undefined ? undefined : { description });
      },
      now: () => Date.now(),
    }),
    [],
  );

  const opened = route.page === "item" ? items.find((item) => item.id === route.id) : undefined;
  const title = opened === undefined ? null : itemLine(opened).title;
  const kind = opened?.kind ?? null;
  const openedId = opened?.id ?? null;
  useEffect(() => {
    if (openedId !== null && kind !== null) rememberInboxItem(openedId, kind);
  }, [kind, openedId]);
  useEffect(() => {
    publishOpenItem(title === null || kind === null ? null : { title, kind });
    return () => publishOpenItem(null);
  }, [kind, title]);

  return <InboxPage route={route} items={items} decisions={decisions} auto={auto} threadsLoading={threadsLoading} host={host} />;
}

/** The count on the Inbox's navigation entry: what waits on you, red when something is overdue or broken. */
export function useInboxBadge(): ExperimentalBadge | null {
  const { items } = useInboxItems(false);
  const counts = useMemo(() => waitingCounts(items), [items]);
  if (counts.all === 0) return null;
  const pressing = counts.overdue > 0 || counts.fix > 0;
  return {
    count: counts.all,
    tone: pressing ? "critical" : "neutral",
    label: `${counts.all} waiting on you${counts.overdue > 0 ? `, ${counts.overdue} overdue` : ""}`,
  };
}

/**
 * An item page reads "Inbox / Decide > the item's title": BB draws the panel's
 * name itself, so the first crumb here is the item's kind, which leads back to
 * that tab of the list. The list adds nothing to the panel's own title.
 */
export function useInboxPageTitle({ subPath }: PluginNavPanelProps): ExperimentalPageTitle | null {
  const pluginId = usePluginId();
  const open = useSyncExternalStore(subscribeOpenItem, readOpenItem, readOpenItem);
  const route = parseInboxRoute(subPath);
  // A phone's title bar has no room for crumbs; the item page draws its own way back.
  const narrow = useMediaQuery(INBOX_NARROW_QUERY);
  if (route.page !== "item" || narrow) return null;
  if (open === null) return { breadcrumbs: [{ label: "Item" }], windowTitle: "Inbox" };
  return {
    breadcrumbs: [
      { label: WAITING_LABEL[open.kind], to: `/plugins/${pluginId}/${INBOX_PANEL}/${inboxRoutePath({ page: "list", kind: open.kind })}` },
      { label: open.title },
    ],
    windowTitle: `${open.title} · Inbox`,
  };
}
