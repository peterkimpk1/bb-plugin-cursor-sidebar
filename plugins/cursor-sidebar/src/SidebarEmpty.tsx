import type { ReactNode } from "react";
import { Icon } from "@/components/ui/icon";

/** A sidebar list with nothing in it: a mark, what is missing, and why. */
export function Empty({ title, detail, icon = "Inbox" }: { title: string; detail: ReactNode; icon?: "Inbox" | "CircleCheck" | "Search" }) {
  return (
    <div className="mx-1.5 mt-2 flex flex-col items-center rounded-lg border border-dashed border-sidebar-border px-4 py-6 text-center">
      <span className="mb-2 flex size-8 items-center justify-center rounded-md bg-sidebar-accent/60 text-sidebar-foreground/73">
        <Icon name={icon} className="size-4" />
      </span>
      <p className="text-xs font-medium text-sidebar-foreground/95">{title}</p>
      <p className="mt-1 text-2xs leading-4 text-sidebar-foreground/73">{detail}</p>
    </div>
  );
}
