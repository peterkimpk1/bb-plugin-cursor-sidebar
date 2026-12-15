import { useEffect, useState } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import type { FindTasksResult, cursorSidebarRpcContract } from "./server";
import { taskQueryOf } from "./task-match";

/** Typing settles before Tasks is asked. */
const PAUSE_MS = 220;

export type TaskSearchState =
  | { status: "idle" }
  | { status: "loading"; query: string }
  | { status: "ready"; query: string; result: FindTasksResult }
  | { status: "failed"; query: string };

/**
 * Find's task results for a query, asked once typing pauses. A query too short
 * to mean anything asks nothing. An answer for an older query is dropped.
 */
export function useTaskSearch(query: string): TaskSearchState {
  const rpc = useRpc<typeof cursorSidebarRpcContract>();
  const trimmed = query.trim();
  const asks = taskQueryOf(trimmed) !== null;
  const [state, setState] = useState<TaskSearchState>({ status: "idle" });

  useEffect(() => {
    if (!asks) {
      setState({ status: "idle" });
      return;
    }
    let current = true;
    setState((previous) =>
      previous.status === "ready" && previous.query === trimmed ? previous : { status: "loading", query: trimmed },
    );
    const timer = window.setTimeout(() => {
      rpc.call("findTasks", { query: trimmed }).then(
        (result) => {
          if (current) setState({ status: "ready", query: trimmed, result });
        },
        () => {
          if (current) setState({ status: "failed", query: trimmed });
        },
      );
    }, PAUSE_MS);
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [asks, rpc, trimmed]);

  return state;
}
