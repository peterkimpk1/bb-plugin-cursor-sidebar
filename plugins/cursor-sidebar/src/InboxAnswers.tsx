/** The Answers tab: what was answered in the last weeks, by you and by Auto, and how often it was what the agent suggested. */
import { useCallback, useEffect, useState } from "react";
import { cn } from "@/lib/utils";
import { AnswerList } from "./InboxAnswerRow";
import type { InboxAnswer, InboxAnswers as Answers } from "./inbox-answers";
import type { InboxHost } from "./InboxPage";

const REREAD_MS = 60_000;
const SHOWS = {
  all: { label: "Everyone", keep: () => true },
  owner: { label: "You", keep: (answer) => answer.by === "owner" },
  auto: { label: "Auto", keep: (answer) => answer.by === "auto" },
  other: { label: "Not the suggestion", keep: (answer) => answer.followed === false },
} satisfies Record<string, { label: string; keep: (answer: InboxAnswer) => boolean }>;
type Show = keyof typeof SHOWS;

/** "You answered 95 and Auto 13. …" The share counts only answers whose record says which way they went. */
export function answersLine(answers: readonly InboxAnswer[], days: number): string {
  const yours = answers.filter((answer) => answer.by === "owner");
  const compared = yours.filter((answer) => answer.followed !== null);
  const followed = compared.filter((answer) => answer.followed).length;
  const share = compared.length === 0 ? "" : ` You went with the suggestion ${followed} of ${compared.length} times.`;
  return `In the last ${days} days you answered ${yours.length} and Auto ${answers.length - yours.length}.${share}`;
}

export function InboxAnswers({ host }: { host: InboxHost }) {
  const [state, setState] = useState<{ answers: Answers | null; failed: boolean }>({ answers: null, failed: false });
  const [show, setShow] = useState<Show>("all");
  const load = useCallback(async () => {
    try {
      setState({ answers: await host.answers(), failed: false });
    } catch {
      setState((current) => ({ ...current, failed: true }));
    }
  }, [host]);
  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), REREAD_MS);
    return () => clearInterval(timer);
  }, [load]);

  const { answers, failed } = state;
  if (answers === null) {
    return <p role="status" className="px-3 pt-10 text-center text-sm text-muted-foreground">{failed ? "Couldn’t read the answers. It tries again in a minute." : "Reading the answers…"}</p>;
  }
  const shown = answers.answers.filter(SHOWS[show].keep);
  return (
    <section aria-label="Answers" data-inbox-answers="" className="pt-4">
      <p className="px-3 text-sm text-muted-foreground">{answersLine(answers.answers, answers.days)}</p>
      <div role="group" aria-label="Whose answers" className="flex flex-wrap gap-1.5 px-3 pb-2 pt-3">
        {(Object.keys(SHOWS) as Show[]).map((key) => (
          <button
            key={key}
            type="button"
            aria-pressed={show === key}
            onClick={() => setShow(key)}
            className={cn(
              "inline-flex min-h-8 items-center gap-1.5 rounded-full border px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-md:min-h-11",
              show === key ? "border-foreground/40 bg-muted font-medium text-foreground" : "border-border text-muted-foreground hover:bg-state-hover",
            )}
          >
            {SHOWS[key].label}
            <span className="text-xs tabular-nums text-muted-foreground">{answers.answers.filter(SHOWS[key].keep).length}</span>
          </button>
        ))}
      </div>
      {shown.length === 0 ? <p className="px-3 pt-6 text-sm text-muted-foreground">No answers here yet.</p> : <AnswerList answers={shown} now={host.now()} host={host} />}
    </section>
  );
}
