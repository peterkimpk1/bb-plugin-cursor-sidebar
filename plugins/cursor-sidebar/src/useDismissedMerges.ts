import { useCallback, useEffect, useSyncExternalStore } from "react";
import { useRealtime, useRealtimeConnectionState, useRpc } from "@get-bb/plugin-sdk/app";
import { DISMISSED_MERGES_CHANNEL } from "./channels";
import type { cursorSidebarRpcContract } from "./server";

type Rpc = ReturnType<typeof useRpc<typeof cursorSidebarRpcContract>>;

// Shared across the sidebar count, navigation badge and Inbox page so a
// dismissed pull request disappears everywhere at once.
let dismissed: ReadonlySet<string> = new Set();
const listeners = new Set<() => void>();
let generation = 0;
let reading: Promise<void> | null = null;

function setDismissed(urls: readonly string[]) {
  dismissed = new Set(urls);
  for (const notify of listeners) notify();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const snapshot = () => dismissed;

function load(rpc: Rpc): Promise<void> {
  if (reading !== null) return reading;
  const mine = ++generation;
  const current = (async () => {
    try {
      const result = await rpc.call("dismissedMerges", {});
      if (mine === generation) setDismissed(result.urls);
    } catch {
      // Keep the current set; the next reconnect or event reads again.
    } finally {
      if (reading === current) reading = null;
    }
  })();
  reading = current;
  return current;
}

/** Pull request URLs hidden from the Inbox without merging or closing them. */
export function useDismissedMerges(enabled = true): { urls: ReadonlySet<string>; dismiss: (url: string) => Promise<void> } {
  const rpc = useRpc<typeof cursorSidebarRpcContract>();
  const connection = useRealtimeConnectionState();
  const urls = useSyncExternalStore(subscribe, snapshot, snapshot);

  useEffect(() => {
    if (!enabled) return;
    void load(rpc);
  }, [connection, enabled, rpc]);

  useRealtime(DISMISSED_MERGES_CHANNEL, () => {
    if (!enabled) return;
    void load(rpc);
  });

  const dismiss = useCallback(
    async (url: string) => {
      const result = await rpc.call("dismissMerge", { url });
      generation += 1;
      reading = null;
      setDismissed(result.urls);
    },
    [rpc],
  );

  return { urls, dismiss };
}
