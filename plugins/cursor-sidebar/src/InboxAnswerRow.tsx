/** One answer as a row that opens in place on what was asked. The Answers tab and "Answered by Auto" both list these. */
import { useId, useState } from "react";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import type { InboxAnswer } from "./inbox-answers";
import type { InboxHost } from "./InboxPage";
import { agoLabel } from "./inbox-model";

const LINK = "inline-flex min-h-8 items-center rounded-md border border-border px-3 text-sm font-medium text-foreground hover:bg-state-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-md:min-h-11";

/** An answer as the list shows it. `asked` is null when it was not saved, `followed` when nobody can say. */
export type ShownAnswer = Omit<InboxAnswer, "asked" | "kind" | "suggested"> & { asked: InboxAnswer["asked"] | null; suggested?: string | null };

export function AnswerList({ answers, now, host }: { answers: readonly ShownAnswer[]; now: number; host: InboxHost }) {
  return (
    <ul className="flex flex-col">
      {answers.map((answer) => (
        <AnswerRow key={answer.id} answer={answer} now={now} host={host} />
      ))}
    </ul>
  );
}

function AnswerRow({ answer, now, host }: { answer: ShownAnswer; now: number; host: InboxHost }) {
  const [open, setOpen] = useState(false);
  const bodyId = useId();
  const { taskKey, threadId } = answer;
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
        <span className={cn("min-w-0 font-medium", open ? "flex-1" : "max-w-[50%] shrink-0 truncate")}>{taskKey === null ? answer.title : `${taskKey} ${answer.title}`}</span>
        {open ? null : <span className="min-w-0 flex-1 truncate text-muted-foreground">{answer.answer}</span>}
        {answer.followed === false ? <span className="shrink-0 text-xs text-[color:var(--warning-text,var(--attention))] max-md:hidden">Not the suggestion</span> : null}
        <span className="w-8 shrink-0 text-right text-[13px] text-muted-foreground">{answer.by === "auto" ? "Auto" : "You"}</span>
        <span className="w-8 shrink-0 text-right text-[13px] tabular-nums text-muted-foreground">{agoLabel(answer.at, now)}</span>
      </button>
      {open ? (
        <div id={bodyId} className="mb-2 ml-9 mr-3 flex flex-col gap-3 pb-3 pt-1 max-md:ml-3">
          <Asked answer={answer} host={host} />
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

function Asked({ answer: { asked, answer, by, suggested, followed }, host }: { answer: ShownAnswer; host: InboxHost }) {
  const whose = by === "auto" ? "Auto’s answer" : "Your answer";
  const said = (
    <div className="rounded-md border border-primary/60 bg-primary/10 px-3 py-2 text-sm">
      <span className="block text-xs leading-5 text-muted-foreground">{whose}</span>
      <span className="block font-medium">{answer}</span>
      {followed === false && suggested ? <span className="block text-muted-foreground">Suggested: {suggested}</span> : null}
    </div>
  );
  if (asked?.kind === "questions") {
    // Words of the owner's own are on no option, so they are shown above them.
    const onlyPicks = answer === asked.questions.map((question) => question.options.filter((option) => option.picked).map((option) => option.label).join(": ")).join("; ");
    return (
      <>
        {onlyPicks ? null : said}
        {asked.questions.map((question, index) => (
          <div key={index}>
            {question.prompt ? <host.Markdown content={question.prompt} className="text-sm leading-6" /> : null}
            <ul className="mt-2 flex flex-col gap-1.5 text-sm">
              {question.options.map((option, at) => (
                <li key={at} data-picked={option.picked ? "" : undefined} className={cn("flex gap-2.5 rounded-md border px-3 py-2", option.picked ? "border-primary/60 bg-primary/10" : "border-border")}>
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium">{option.label}</span>
                    {option.description === null ? null : <span className="block text-muted-foreground">{option.description}</span>}
                  </span>
                  {option.picked ? <span className="shrink-0 text-xs leading-5 text-muted-foreground">{by === "auto" ? "Auto picked this" : "You picked this"}</span> : null}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </>
    );
  }
  return (
    <>
      {said}
      {asked === null ? (
        <p className="text-sm text-muted-foreground">What was asked was not saved with this answer.</p>
      ) : (
        asked.request && <host.Markdown content={asked.request} className="text-sm leading-6" />
      )}
    </>
  );
}
