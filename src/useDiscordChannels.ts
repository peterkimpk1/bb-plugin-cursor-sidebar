import { useEffect, useMemo, useRef, useState } from "react";
import { useRpc, type PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import { DISCORD_PLUGIN_ID, type cursorSidebarRpcContract } from "./server";

const BATCH_SIZE = 200;
const NONE: ReadonlyMap<string, string> = new Map();

/**
 * The Discord channel each run the Discord plugin started came from, keyed by
 * thread id. Only threads that plugin spawned are asked about, so every other
 * row shows nothing. BB can list a new run a moment before the plugin records
 * the start, so a run with no answer yet is asked again whenever it changes.
 * An answer never changes once given, and is kept.
 */
export function useDiscordChannels(threads: readonly PluginSidebarThread[]): ReadonlyMap<string, string> {
  const rpc = useRpc<typeof cursorSidebarRpcContract>();
  const [channels, setChannels] = useState<ReadonlyMap<string, string>>(NONE);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const key = useMemo(
    () =>
      threads
        .filter((thread) => thread.originPluginId === DISCORD_PLUGIN_ID && !channels.has(thread.id))
        .map((thread) => `${thread.id}@${thread.updatedAt}`)
        .sort()
        .join("\0"),
    [threads, channels],
  );
  useEffect(() => {
    if (key === "") return;
    const ids = key.split("\0").map((entry) => entry.slice(0, entry.lastIndexOf("@")));
    void (async () => {
      const found: [string, string][] = [];
      for (let index = 0; index < ids.length; index += BATCH_SIZE) {
        const result = await rpc.call("discordChannels", { threadIds: ids.slice(index, index + BATCH_SIZE) });
        found.push(...Object.entries(result.channels));
      }
      if (!mounted.current || found.length === 0) return;
      setChannels((previous) => {
        const next = new Map(previous);
        for (const [threadId, channel] of found) next.set(threadId, channel);
        return next;
      });
    })().catch(() => {
      // A failed read marks nothing; the run is asked again when it next changes.
    });
  }, [rpc, key]);
  return channels;
}
