/** "Back to approval", over the Tasks page an Inbox item opened. */
import { useEffect, useLayoutEffect, useState } from "react";
import { experimental_usePluginId as usePluginId } from "@get-bb/plugin-sdk/app";
import { Icon } from "@/components/ui/icon";
import { useOpenInbox } from "./inbox-open";
import { followPath, rememberedKind, returnLabel, watchPath, type InboxReturn } from "./inbox-return";

/** The left edge of BB's main pane, which moves with the sidebar. */
function useMainLeft(active: boolean): number {
  const [left, setLeft] = useState(0);
  useLayoutEffect(() => {
    const main = active ? document.querySelector("main") : null;
    if (main === null) return;
    const measure = () => setLeft(main.getBoundingClientRect().left);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(main);
    return () => observer.disconnect();
  }, [active]);
  return left;
}

export function InboxReturnButton() {
  const pluginId = usePluginId();
  const openInbox = useOpenInbox();
  const [state, setState] = useState<InboxReturn>(() => ({ path: window.location.pathname, itemId: null }));
  useEffect(() => watchPath((path) => setState((current) => followPath(current, path, pluginId))), [pluginId]);
  const { itemId } = state;
  const left = useMainLeft(itemId !== null);
  if (itemId === null) return null;
  return (
    <button
      type="button"
      data-inbox-return=""
      style={{ left: left + 16 }}
      className="fixed bottom-[max(1rem,env(safe-area-inset-bottom))] z-30 inline-flex h-10 items-center gap-1.5 rounded-full border border-border bg-popover pl-2.5 pr-4 text-sm font-medium text-popover-foreground shadow-lg hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-md:h-11"
      onClick={() => openInbox({ page: "item", id: itemId })}
    >
      <Icon name="ChevronLeft" aria-hidden="true" className="size-4 shrink-0" />
      {returnLabel(rememberedKind(itemId))}
    </button>
  );
}
