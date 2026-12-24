import { useCallback, useEffect, useRef, useState } from "react";
import { useRealtime, useRealtimeConnectionState, useRpc } from "@get-bb/plugin-sdk/app";
import { INBOX_AUTO_CHANNEL } from "./channels";
import type { InboxAutoState } from "./inbox-auto";
import type { cursorSidebarRpcContract } from "./server";

export interface InboxAuto {
  /** Null until the server has said, so the switch never shows a guess. */
  state: InboxAutoState | null;
  /** Throws when the server did not save it. */
  set: (change: { enabled?: boolean; approvals?: boolean }) => Promise<void>;
}

/** Whether the Inbox takes the first answer for you. The server holds it, so every window agrees. */
export function useInboxAuto(onChange: () => void): InboxAuto {
  const rpc = useRpc<typeof cursorSidebarRpcContract>();
  const connection = useRealtimeConnectionState();
  const [state, setState] = useState<InboxAutoState | null>(null);
  const latest = useRef(0);
  const load = useCallback(async () => {
    const mine = ++latest.current;
    try {
      const next = await rpc.call("inboxAuto", {});
      if (mine === latest.current) setState(next);
    } catch {
      // The switch stays as it was; the next reconnect or change reads again.
    }
  }, [rpc]);
  useEffect(() => {
    void load();
  }, [connection, load]);
  useRealtime(INBOX_AUTO_CHANNEL, () => {
    void load();
    onChange();
  });
  const set = useCallback(
    async (change: { enabled?: boolean; approvals?: boolean }) => {
      const next = await rpc.call("setInboxAuto", change);
      latest.current++;
      setState(next);
    },
    [rpc],
  );
  return { state, set };
}
