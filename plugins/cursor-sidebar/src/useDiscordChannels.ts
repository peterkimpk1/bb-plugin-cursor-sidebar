import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useRpc, type PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import type { cursorSidebarRpcContract } from "./server";
import { DISCORD_PLUGIN_ID } from "./owner-plugins";

const BATCH_SIZE = 200;
/** How often a run with no answer is asked about again while nothing about it changes. */
const RETRY_MS = 5 * 60_000;
const NONE: ReadonlyMap<string, string> = new Map();

/**
 * The Discord channel each run the Discord plugin started came from, keyed by
 * thread id. Only threads that plugin spawned are asked about, so every other
 * row shows nothing. Each version of a run is asked about once: a run with no
 * answer yet is asked again when it changes (BB can list a new run a moment
 * before the plugin records the start), every five minutes, and when the window
 * comes back into view (the Discord plugin may have been updated or turned on).
 * A run already being asked about is not asked again until that answer comes
 * back; a change or a retry meanwhile asks it again then. An answer never
 * changes once given, and is kept.
 */
export function useDiscordChannels(threads: readonly PluginSidebarThread[]): ReadonlyMap<string, string> {
  const rpc = useRpc<typeof cursorSidebarRpcContract>();
  const [channels, setChannels] = useState<ReadonlyMap<string, string>>(NONE);
  const [round, setRound] = useState(0);
  // The updatedAt each run was last asked about at, and the runs being asked about now.
  const asked = useRef(new Map<string, number>());
  const pending = useRef(new Set<string>());
  const mounted = useRef(true);

  // The list stops asking as React removes it. A layout cleanup runs in that
  // commit; an effect cleanup runs later, after a lookup may have come back.
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    // Forget every version asked about, so each run with no answer is asked
    // again: now, or, for one being asked about, as soon as that answer comes back.
    const retry = () => {
      asked.current.clear();
      setRound((value) => value + 1);
    };
    const timer = window.setInterval(retry, RETRY_MS);
    const wake = () => {
      if (document.visibilityState === "visible") retry();
    };
    document.addEventListener("visibilitychange", wake);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", wake);
    };
  }, []);

  useEffect(() => {
    const due = threads.filter(
      (thread) =>
        thread.originPluginId === DISCORD_PLUGIN_ID &&
        !channels.has(thread.id) &&
        !pending.current.has(thread.id) &&
        asked.current.get(thread.id) !== thread.updatedAt,
    );
    if (due.length === 0) return;
    for (const thread of due) {
      asked.current.set(thread.id, thread.updatedAt);
      pending.current.add(thread.id);
    }
    const ids = due.map((thread) => thread.id);
    void (async () => {
      for (let index = 0; index < ids.length; index += BATCH_SIZE) {
        // An unmounted list asks nothing more; a list mounted again asks for itself.
        if (!mounted.current) break;
        const batch = ids.slice(index, index + BATCH_SIZE);
        try {
          const result = await rpc.call("discordChannels", { threadIds: batch });
          const found = Object.entries(result.channels);
          if (mounted.current && found.length > 0) {
            setChannels((previous) => {
              const next = new Map(previous);
              for (const [threadId, channel] of found) next.set(threadId, channel);
              return next;
            });
          }
        } catch {
          // A failed read marks nothing; the run is asked again when it changes or on the next retry.
        } finally {
          for (const threadId of batch) pending.current.delete(threadId);
          // A run of this batch that changed, or was due a retry, while it was
          // being asked about is asked again now, not after the batches behind it.
          if (mounted.current) setRound((value) => value + 1);
        }
      }
    })();
  }, [rpc, threads, channels, round]);

  return channels;
}
