import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { useRealtimeConnectionState, useRpc } from "@get-bb/plugin-sdk/app";
import type { DecisionAnswer, DecisionDelivery, DecisionProject, SweepResult, UndeliveredAnswer, cursorSidebarRpcContract } from "./server";
import { isSettledDelivery } from "./decision-delivery";

/**
 * Tasks and Opsdesk publish on their own channels, which this plugin cannot
 * hear, so a task answered or closed anywhere else (in the asking thread, from
 * the CLI, on the board) only leaves the queue on the next read. The list on
 * screen reads often; the chip's count alone reads rarely.
 */
const WATCHING_POLL_MS = 30_000;
const IDLE_POLL_MS = 2 * 60_000;
/** Focus and a tab coming back read past the server's shared read, at most this often. */
const WAKE_GAP_MS = 5_000;

export type DecisionsState =
  | { status: "loading" }
  | { status: "unavailable"; reason: string | null }
  | {
      status: "ready";
      projects: DecisionProject[];
      /** When Opsdesk last answered a read. */
      checkedAt: number;
      /** Why the latest read failed; the cards are then from `checkedAt`. */
      refreshError: string | null;
    };

export interface Decisions {
  state: DecisionsState;
  /** Open decisions and approvals, plus answers the asker was not told, across every project. */
  count: number;
  /** Past due and still waiting; a decision that went ahead with its default is not. */
  overdue: number;
  /** `fresh` skips the server's shared read, e.g. when the list opens. */
  refresh: (fresh?: boolean) => Promise<void>;
  /**
   * Records the answer through Opsdesk; throws its error so the card can show
   * it. Resolves with what Opsdesk reported about telling the asker.
   */
  answer: (projectId: string, taskId: string, answer: DecisionAnswer) => Promise<DecisionDelivery | null>;
  /** Closes a decision already answered elsewhere, sending nothing; throws Opsdesk's error. */
  closeAnsweredElsewhere: (projectId: string, taskId: string, note: string) => Promise<void>;
  /**
   * Closes the decisions a thread already recorded an answer for, then reads
   * fresh. Never throws: a sweep that could not run is reported under `failed`,
   * and the read happens either way.
   */
  sweep: () => Promise<SweepResult>;
  /** Sends an undelivered answer again; throws Opsdesk's error. */
  retryDelivery: (projectId: string, taskId: string) => Promise<DecisionDelivery | null>;
  /** Leaves an answer undelivered on purpose; throws Opsdesk's error. */
  acknowledgeDelivery: (projectId: string, taskId: string) => Promise<void>;
}

const OUTCOMES: readonly UndeliveredAnswer["outcome"][] = ["no-asker", "asker-gone", "failed", "not-sent", "interrupted"];

function toUndelivered(row: { taskId: string; key: string; title: string }, delivery: DecisionDelivery): UndeliveredAnswer {
  const outcome = OUTCOMES.find((candidate) => candidate === delivery.outcome) ?? "failed";
  return { taskId: row.taskId, key: row.key, title: row.title, answer: "", outcome, threadId: delivery.threadId, detail: delivery.detail };
}

type Rpc = ReturnType<typeof useRpc<typeof cursorSidebarRpcContract>>;

// One queue for every place that shows it. The page, the navigation badge and
// the sidebar's count each call `useDecisions`; were each to keep its own copy,
// an answer given on the page would leave the other counts stale until their
// next poll.
let shared: DecisionsState = { status: "loading" };
const listeners = new Set<() => void>();
/** Bumped by every read and every local change, so an older read cannot overwrite a newer queue. */
let generation = 0;
/** The read in flight, so callers that ask at the same moment share it. */
let reading: { fresh: boolean; done: Promise<void> } | null = null;
let lastWake = 0;

function setShared(next: DecisionsState | ((current: DecisionsState) => DecisionsState)) {
  const value = typeof next === "function" ? next(shared) : next;
  if (value === shared) return;
  shared = value;
  for (const notify of listeners) notify();
}
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const snapshot = () => shared;

function read(rpc: Rpc, fresh: boolean): Promise<void> {
  // A plain read joins any read in flight; a fresh one only joins a fresh one.
  if (reading !== null && (reading.fresh || !fresh)) return reading.done;
  const mine = ++generation;
  // Registered before it starts, so a read that fails at once still clears itself.
  const entry = { fresh, done: Promise.resolve() };
  reading = entry;
  entry.done = (async () => {
    try {
      const result = await rpc.call("decisions", { fresh });
      if (mine !== generation) return;
      if (!result.available) {
        setShared({ status: "unavailable", reason: result.reason });
        return;
      }
      // A project that failed this read keeps the cards it had, so a busy
      // Tasks store does not empty the list or the count between polls.
      setShared((current) => {
        const previous = new Map(current.status === "ready" ? current.projects.map((project) => [project.projectId, project]) : []);
        const projects = result.projects.map((project) =>
          project.error === null
            ? project
            : {
                ...project,
                rows: previous.get(project.projectId)?.rows ?? [],
                undelivered: previous.get(project.projectId)?.undelivered ?? [],
              },
        );
        return { status: "ready", projects, checkedAt: Date.now(), refreshError: null };
      });
    } catch (cause) {
      if (mine !== generation) return;
      const reason = cause instanceof Error ? cause.message : String(cause);
      // Keep the last good queue on screen, and say it is from the last good read.
      setShared((current) => (current.status === "ready" ? { ...current, refreshError: reason } : { status: "unavailable", reason }));
    } finally {
      if (reading === entry) reading = null;
    }
  })();
  return entry.done;
}

/** Applies a change to one project's cards until the next read confirms it. */
function patchProject(projectId: string, patch: (project: DecisionProject) => DecisionProject) {
  // The read in flight began before this change, so it is dropped and the next read starts anew.
  generation++;
  reading = null;
  setShared((current) =>
    current.status !== "ready"
      ? current
      : { ...current, projects: current.projects.map((project) => (project.projectId === projectId ? patch(project) : project)) },
  );
}

// One poll for all of them: every 30 seconds while a list is on screen, otherwise every two minutes.
const mounted = new Set<{ watching: boolean; rpc: Rpc }>();
let pollTimer: number | null = null;
let pollEvery = 0;
function retime() {
  const every = mounted.size === 0 ? 0 : [...mounted].some((entry) => entry.watching) ? WATCHING_POLL_MS : IDLE_POLL_MS;
  if (every === pollEvery) return;
  if (pollTimer !== null) window.clearInterval(pollTimer);
  pollEvery = every;
  pollTimer =
    every === 0
      ? null
      : window.setInterval(() => {
          const [first] = mounted;
          if (first !== undefined && document.visibilityState === "visible") void read(first.rpc, false);
        }, every);
}

/** `watching` is true while the list is on screen. */
export function useDecisions(watching: boolean): Decisions {
  const rpc = useRpc<typeof cursorSidebarRpcContract>();
  const connection = useRealtimeConnectionState();
  const state = useSyncExternalStore(subscribe, snapshot, snapshot);

  const refresh = useCallback((fresh = false) => read(rpc, fresh), [rpc]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    const entry = { watching, rpc };
    mounted.add(entry);
    retime();
    return () => {
      mounted.delete(entry);
      retime();
    };
  }, [rpc, watching]);

  // Coming back to the window is when a stale card misleads, so it reads fresh.
  useEffect(() => {
    const wake = () => {
      if (document.visibilityState !== "visible" || Date.now() - lastWake < WAKE_GAP_MS) return;
      lastWake = Date.now();
      void refresh(true);
    };
    window.addEventListener("focus", wake);
    document.addEventListener("visibilitychange", wake);
    return () => {
      window.removeEventListener("focus", wake);
      document.removeEventListener("visibilitychange", wake);
    };
  }, [refresh]);

  // Signals sent while the connection was down are lost, so a reconnect reads fresh.
  const lastConnection = useRef(connection);
  useEffect(() => {
    const was = lastConnection.current;
    lastConnection.current = connection;
    if (was === "reconnecting" && connection === "connected") void refresh(true);
  }, [connection, refresh]);

  const answer = useCallback(
    async (projectId: string, taskId: string, decision: DecisionAnswer) => {
      const result = await rpc.call("answerDecision", { projectId, taskId, answer: decision });
      if (!result.ok) {
        // The card may be stale: the task can have been answered or closed
        // elsewhere. Reading fresh drops it; Opsdesk wrote nothing.
        void refresh(true);
        throw new Error(result.error ?? "Opsdesk did not record the answer.");
      }
      const delivery = result.delivery;
      // The answer is recorded either way. When the asker was not told, the
      // card turns into a "not delivered" notice instead of disappearing.
      patchProject(projectId, (project) => {
        const row = project.rows.find((candidate) => candidate.taskId === taskId);
        const rows = project.rows.filter((candidate) => candidate.taskId !== taskId);
        if (row === undefined || delivery === null || isSettledDelivery(delivery)) return { ...project, rows };
        const undelivered = [...project.undelivered.filter((u) => u.taskId !== taskId), toUndelivered(row, delivery)];
        return { ...project, rows, undelivered };
      });
      void refresh(true);
      return delivery;
    },
    [refresh, rpc],
  );

  /** Close a card already answered elsewhere. Nothing is sent, so it just leaves the list. */
  const closeAnsweredElsewhere = useCallback(
    async (projectId: string, taskId: string, note: string) => {
      const result = await rpc.call("closeDecisionAnsweredElsewhere", { projectId, taskId, note });
      if (!result.ok) {
        void refresh(true);
        throw new Error(result.error ?? "Opsdesk did not close the decision.");
      }
      patchProject(projectId, (project) => ({ ...project, rows: project.rows.filter((row) => row.taskId !== taskId) }));
      void refresh(true);
    },
    [refresh, rpc],
  );

  const sweep = useCallback(async (): Promise<SweepResult> => {
    let result: SweepResult;
    try {
      result = await rpc.call("clearAnsweredDecisions", {});
    } catch (cause) {
      result = { supported: true, cleared: [], failed: [{ name: "Answered decisions", reason: cause instanceof Error ? cause.message : String(cause) }] };
    }
    // Opsdesk closed these, so they leave every count now; the read below confirms it.
    for (const projectId of new Set(result.cleared.map((cleared) => cleared.projectId))) {
      const gone = new Set(result.cleared.filter((cleared) => cleared.projectId === projectId).map((cleared) => cleared.taskId));
      patchProject(projectId, (project) => ({ ...project, rows: project.rows.filter((row) => !gone.has(row.taskId)) }));
    }
    await read(rpc, true);
    return result;
  }, [rpc]);

  const retryDelivery = useCallback(
    async (projectId: string, taskId: string) => {
      const result = await rpc.call("retryDecisionDelivery", { projectId, taskId });
      if (!result.ok) throw new Error(result.error ?? "Opsdesk did not send the answer.");
      const delivery = result.delivery;
      patchProject(projectId, (project) => ({
        ...project,
        undelivered: isSettledDelivery(delivery)
          ? project.undelivered.filter((u) => u.taskId !== taskId)
          : project.undelivered.map((u) => (u.taskId === taskId && delivery !== null ? { ...toUndelivered(u, delivery), answer: u.answer } : u)),
      }));
      void refresh(true);
      return delivery;
    },
    [refresh, rpc],
  );

  const acknowledgeDelivery = useCallback(
    async (projectId: string, taskId: string) => {
      const result = await rpc.call("acknowledgeDecisionDelivery", { projectId, taskId });
      if (!result.ok) throw new Error(result.error ?? "Opsdesk did not update the answer.");
      patchProject(projectId, (project) => ({ ...project, undelivered: project.undelivered.filter((u) => u.taskId !== taskId) }));
      void refresh(true);
    },
    [refresh, rpc],
  );

  const rows = useMemo(() => (state.status === "ready" ? state.projects.flatMap((project) => project.rows) : []), [state]);
  const undelivered = state.status === "ready" ? state.projects.reduce((sum, project) => sum + project.undelivered.length, 0) : 0;
  return {
    state,
    count: rows.length + undelivered,
    overdue: rows.filter((row) => row.isOverdue && !row.hasDefaulted).length,
    refresh,
    answer,
    closeAnsweredElsewhere,
    sweep,
    retryDelivery,
    acknowledgeDelivery,
  };
}
