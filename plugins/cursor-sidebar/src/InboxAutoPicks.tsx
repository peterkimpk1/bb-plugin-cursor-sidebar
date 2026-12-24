/** What Auto answered in the last day, so a pick made for you is never out of sight. */
import type { AutoPick } from "./inbox-auto";
import type { InboxHost } from "./InboxPage";
import { AnswerList, type ShownAnswer } from "./InboxAnswerRow";

const SHOWN_MS = 24 * 60 * 60_000;

function shown(pick: AutoPick): ShownAnswer {
  const { asked, ...rest } = pick;
  return {
    ...rest,
    id: `${pick.at}:${pick.taskKey ?? pick.threadId}`,
    by: "auto",
    followed: true,
    // Auto always takes the first option.
    asked: asked?.kind === "questions" ? { kind: "questions", questions: asked.questions.map(({ prompt, options }) => ({ prompt, options: options.map((option, at) => ({ ...option, picked: at === 0 })) })) } : asked,
  };
}

export function InboxAutoPicks({ picks, now, host }: { picks: readonly AutoPick[]; now: number; host: InboxHost }) {
  const recent = picks.filter((pick) => now - pick.at < SHOWN_MS);
  if (recent.length === 0) return null;
  return (
    <section aria-label="Answered by Auto" data-inbox-auto-picks="" className="pt-5">
      <h2 className="px-3 pb-1.5 text-xs font-medium uppercase tracking-wide text-muted-foreground">Answered by Auto</h2>
      <AnswerList answers={recent.map(shown)} now={now} host={host} />
    </section>
  );
}
