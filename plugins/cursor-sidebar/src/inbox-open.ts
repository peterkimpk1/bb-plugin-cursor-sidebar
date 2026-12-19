import { useCallback } from "react";
import { useBbNavigate } from "@get-bb/plugin-sdk/app";
import { inboxRoutePath, type InboxRoute } from "./inbox-model";

/** The Inbox panel's id and URL segment: `/plugins/<this plugin>/inbox`. */
export const INBOX_PANEL = "inbox";

/** Opens the Inbox page in the main window: the list, or one route inside it. */
export function useOpenInbox(): (route?: InboxRoute, options?: { replace?: boolean }) => void {
  const navigate = useBbNavigate();
  return useCallback(
    (route = { page: "list", kind: null }, options) =>
      navigate.toPluginPanel(INBOX_PANEL, { subPath: inboxRoutePath(route), ...(options?.replace ? { replace: true } : {}) }),
    [navigate],
  );
}
