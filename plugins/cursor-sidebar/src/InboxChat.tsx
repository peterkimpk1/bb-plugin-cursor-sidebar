import { useEffect, useRef } from "react";
import { ThreadChat } from "@get-bb/plugin-sdk/app";

function scrollerIn(root: HTMLElement): HTMLElement | null {
  for (const node of root.querySelectorAll<HTMLElement>("*")) {
    if (node.scrollHeight > node.clientHeight && /auto|scroll/.test(getComputedStyle(node).overflowY)) return node;
  }
  return null;
}

/**
 * A thread's conversation, read-only, opened at its newest message. BB's
 * timeline opens at the first one, which is rarely what the ask is about. It
 * stays at the end while messages load, until the reader scrolls or presses in it.
 */
export function InboxChat({ threadId }: { threadId: string }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const root = box.current;
    if (root === null) return;
    let scroller: HTMLElement | null = null;
    const toEnd = () => {
      if (scroller === null || !scroller.isConnected) {
        scroller = scrollerIn(root);
        if (scroller === null) return;
        // Rows can grow after they are added, e.g. an image that loads.
        for (const child of scroller.children) sizes.observe(child);
      }
      scroller.scrollTop = scroller.scrollHeight;
    };
    const sizes = new ResizeObserver(toEnd);
    const rows = new MutationObserver(toEnd);
    rows.observe(root, { childList: true, subtree: true });
    toEnd();
    const inputs = ["wheel", "touchstart", "pointerdown", "keydown"] as const;
    const stop = () => {
      rows.disconnect();
      sizes.disconnect();
      for (const input of inputs) root.removeEventListener(input, stop);
    };
    for (const input of inputs) root.addEventListener(input, stop, { passive: true });
    return stop;
  }, [threadId]);
  return (
    <div ref={box} className="flex min-h-0 flex-1 flex-col">
      <ThreadChat threadId={threadId} variant="timeline" layout="contained" className="min-h-0 flex-1" />
    </div>
  );
}
