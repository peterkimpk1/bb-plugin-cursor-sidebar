/** What Auto answered in the last day, so a pick made for you is never out of sight. A row opens in place on what was asked. */
import { useId, useState } from "react";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import type { AutoPick } from "./inbox-auto";
import type { InboxHost } from "./InboxPage";
import { agoLabel } from "./inbox-model";

const SHOWN_MS = 24 * 60 * 60_000;
const LINK = "inline-flex min-h-8 items-center rounded-md border border-border px-3 text-sm font-medium text-foreground hover:bg-state-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-md:min-h-11";

export function InboxAutoPicks({ picks, now, host }: { picks: readonly AutoPick[]; now: number; host: InboxHost }) {
  const recent = picks.filter((pick) => now - pick.at < SHOWN_MS);
  if (recent.length === 0) return null;
  return (
    <section aria-label="Answered by Auto" data-inbox-auto-picks="" className="pt-5">
      <h2 className="px-3 pb-1.5 text-xs font-medium uppercase tracking-wide text-muted-foreground">Answered by Auto</h2>
      <ul className="flex flex-col">
        {recent.map((pick) => (
          <PickRow key={`${pick.at}:${pick.taskKey ?? pick.threadId}`} pick={pick} now={now} host={host} />
        ))}
      </ul>
    </section>
  );
}

function PickRow({ pick, now, host }: { pick: AutoPick; now: number; host: InboxHost }) {
  const [open, setOpen] = useState(false);
  const bodyId = useId();
  const { taskKey, threadId } = pick;
  return (
    <li>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={open ? bodyId : undefined}
        onClick={() => setOpen(!open)}
        className="flex w-full items-baseline gap-2.5 rounded-lg px-3 py-2 text-left text-sm hover:bg-state-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring max-md:py-3"
      >
        <Icon name="ChevronRight" aria-hidden="true" className={cn("size-3.5 shrink-0 self-center text-muted-foreground transition-transform duration-150 ease-out motion-reduce:transition-none", open && "rotate-90")} />
        <span className={cn("min-w-0 font-medium", open ? "flex-1" : "max-w-[50%] shrink-0 truncate")}>{taskKey === null ? pick.title : `${taskKey} ${pick.title}`}</span>
        {open ? null : <span className="min-w-0 flex-1 truncate text-muted-foreground">{pick.answer}</span>}
        <span className="shrink-0 text-[13px] tabular-nums text-muted-foreground">{agoLabel(pick.at, now)}</span>
      </button>
      {open ? (
        <div id={bodyId} className="mb-2 ml-9 mr-3 flex flex-col gap-3 pb-3 pt-1 max-md:ml-3">
          <Asked pick={pick} host={host} />
          <div className="flex flex-wrap gap-2">
            {taskKey === null ? null : (
              <a href={host.taskHref(taskKey)} className={LINK}>
                Open task
              </a>
            )}
            {threadId === null ? null : (
              <button type="button" className={LINK} onClick={() => host.openThread(threadId)}>
                Open thread
              </button>
            )}
          </div>
        </div>
      ) : null}
    </li>
  );
}

/** Auto always takes the first option, so that is the one marked. */
function Asked({ pick: { asked, answer }, host }: { pick: AutoPick; host: InboxHost }) {
  if (asked?.kind === "questions") {
    return asked.questions.map((question, index) => (
      <div key={index}>
        {question.prompt ? <host.Markdown content={question.prompt} className="text-sm leading-6" /> : null}
        <ul className="mt-2 flex flex-col gap-1.5 text-sm">
          {question.options.map((option, at) => (
            <li key={at} data-picked={at === 0 ? "" : undefined} className={cn("flex gap-2.5 rounded-md border px-3 py-2", at === 0 ? "border-primary/60 bg-primary/10" : "border-border")}>
              <span className="min-w-0 flex-1">
                <span className="block font-medium">{option.label}</span>
                {option.description === null ? null : <span className="block text-muted-foreground">{option.description}</span>}
              </span>
              {at === 0 ? <span className="shrink-0 text-xs leading-5 text-muted-foreground">Auto picked this</span> : null}
            </li>
          ))}
        </ul>
      </div>
    ));
  }
  return (
    <>
      <div className="rounded-md border border-primary/60 bg-primary/10 px-3 py-2 text-sm">
        <span className="block text-xs leading-5 text-muted-foreground">Auto’s answer</span>
        <span className="block font-medium">{answer}</span>
      </div>
      {asked === null ? (
        <p className="text-sm text-muted-foreground">What was asked was not saved with this answer.</p>
      ) : (
        asked.request && <host.Markdown content={asked.request} className="text-sm leading-6" />
      )}
    </>
  );
}
