/**
 * What Auto may never answer, whatever else it is allowed to take. Pure text
 * rules, and deliberately wide: a wrong match only leaves an item waiting,
 * while a miss answers something the owner wanted to see.
 */

/** How a title asks for a judgement of how something looks. */
const TASTE_TITLE = /\btaste\b|\bsign(?:ed|ing)?[\s-]?off\b|\b(?:look|looks|design|redesign|mock-?ups?|demo|html|visual|layout|colou?rs?|round \d+)\b/i;
/** In a longer text those words turn up in passing, so only the plain asks count. */
const TASTE_TEXT = /\btaste\b|\bsign(?:ing)?[\s-]?off on (?:the|this|its) (?:look|design|demo|screens?|layout)|\blook and feel\b|\bdemo\.html\b|\bbuild it as shown\b/i;

/** Kept for the owner's explicit words: credentials, money, posts to people, deleted data, force-pushes, publishing. */
const RESERVED =
  /\b(?:credentials?|provide access|revo[kc]\w*|passwords?|secrets?|api keys?|tokens?|pay(?:ment|ments|ing)?|purchas\w*|buy(?:ing)?|billing|invoices?|refunds?|spend(?:ing)?|e-?mail(?:s|ing)?|post(?:s|ing)?|announce\w*|comments?|team updates?|forward(?:s|ing)?|send(?:s|ing)?|messag(?:e|es|ing)|publish\w*|destructive|irreversibl\w*|delet\w*|drop(?:s|ping)?|purg\w*|wip(?:e|es|ing)|truncat\w*|eras\w*|destroy\w*|force[\s-]?push\w*)\b/i;
/** A plain yes answers none of these: they ask for a pick, a fact, or the owner's own hands. */
const NOT_A_YES = /^(?:(?:decision|approval)\s*:\s*)?(?:choose|decide|identify|confirm|check|restore|which|what|who|how)\b|\bor\b|\bowner action\b/i;
/** Worth stopping for anywhere in the request, not only in its title. */
const RESERVED_TEXT = /\bforce[\s-]?push\w*|\bdelet\w+ (?:\w+ ){0,3}production\b|\bproduction data\b/i;
/** An agent can say so outright, on a line of its own. */
const OWNER_WORDS_LINE = /^\W*Owner words:\W*required\b/im;

/**
 * One more code review is the commonest approval, and what it reviews says
 * nothing about the ask: "a fourth review of the payments page" is no payment.
 * So the subject is cut from the title, up to where a second ask could start.
 */
const EXTRA_REVIEW =
  /\b(?:(?:one|two|three|an?|\d+) (?:more|extra|additional|last|final)|another|extra|additional|covering|final|last|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth|(?:thir|four|fif|six|seven|eigh|nine)teenth|twentieth|\d+(?:st|nd|rd|th))\b[^,;?.]*?\breviews?\b/i;
/**
 * Ending reviews early, or shipping with what a review found still open, is a
 * judgement of the risk, not one more review: it stays the owner's.
 */
const SHIPS_AS_IS =
  /\b(?:no|without|skip\w*|waiv\w*|instead of) (?:[\w-]+ ){0,3}reviews?\b|\b(?:accept\w*|ship\w*|merg\w*|releas\w*|waiv\w*)\b[^;?.]*\b(?:known|open|remaining|unfixed|unresolved)\b[^;?.]*\b(?:limit(?:s|ations?)?|findings?|risks?|problems?|bugs?|issues?|gaps?)\b/i;
/** The same ask when only the request says it: a serious finding is to be accepted, not fixed. */
const ACCEPTS_FINDING =
  /\brated (?:it|them|this|these|both|all\b[^.]{0,20}) (?:a )?P[01]\b|\b(?:findings?|limits?|risks?|P[01]s?)\b[^.\n]{0,40}\b(?:is|are|be|as) (?:recorded as )?accepted\b|\brecord\b[^.\n]{0,40}\bas accepted\b/i;
const REVIEW_SUBJECT =
  /(\breviews?(?: reads?)?)(?:,? by [\w-]+,?)? (?:of|for|on)\b[^,;?]*?(?= and (?:also |then |to )*(?:send|e-?mail|post|messag|announc|forward|publish|pay|buy|purchas|spend|refund|bill|delet|drop|purg|wip|truncat|eras|destroy|force|merg|ship|releas|sign|revok|provid)\w*\b|[,;?]|$)/i;
/**
 * Reviews have no limit (owner, 2026-12-26, in place of "Up to 6 reviews, then
 * ask me"). Agents mark these `Owner words: required` to reach a person; the
 * owner's own rule answers them. Tighter than EXTRA_REVIEW, since it sets aside
 * a line that asks for the owner: "the last change before its review" is not one.
 */
const ALLOWED_REVIEW =
  /\b(?:(?:one|two|three|an?|\d+) (?:more|extra|additional|last|final)|another|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth|(?:thir|four|fif|six|seven|eigh|nine)teenth|twentieth|\d+(?:st|nd|rd|th))\b(?:, (?:and )?last\b)? (?:[\w-]+ ){0,3}?reviews?\b/i;

export type Reserved = "taste" | "owner-words" | "not-a-yes";

/** Whether an approval asks for one more review, which the owner's standing rule covers. */
export function asksForReview(title: string): boolean {
  return EXTRA_REVIEW.test(title);
}

/**
 * Whether the ask is to ship with what a review found still open, or to accept
 * a serious finding. A review's own request tells what the last one found, so
 * there only the title counts.
 */
export function acceptsRisk({ title, request, summary }: { title: string; request: string; summary: string }): boolean {
  return SHIPS_AS_IS.test(title) || (!EXTRA_REVIEW.test(title) && ACCEPTS_FINDING.test(`${request}\n${summary}`));
}

/** Why an approval must wait for the owner; null when Auto may approve it. */
export function reservedApproval(row: { title: string; request: string; summary: string }): Reserved | null {
  const text = `${row.request}\n${row.summary}`;
  const extraReview = EXTRA_REVIEW.test(row.title) && !asksForTaste([row.title]);
  const title = extraReview ? row.title.replace(REVIEW_SUBJECT, "$1") : row.title;
  if (TASTE_TITLE.test(title) || (!extraReview && TASTE_TEXT.test(text))) return "taste";
  if (acceptsRisk(row)) return "owner-words";
  if (RESERVED.test(title) || RESERVED_TEXT.test(text) || (OWNER_WORDS_LINE.test(text) && !(extraReview && ALLOWED_REVIEW.test(title)))) return "owner-words";
  if (NOT_A_YES.test(title)) return "not-a-yes";
  return null;
}

/**
 * A default that only says to wait for the owner, or for something else, is no
 * answer: taking it would close the question with nothing decided.
 */
export function waitsForAnswer(defaultPick: string): boolean {
  return /\bpending\b|\b(?:until|unless|without)\b[^.]*\b(?:peter|the owner|you|explicit\w*|approv\w*|authori[sz]\w*|confirm\w*|decid\w*|select\w*|rules)\b/i.test(defaultPick);
}

/** Whether a question or a decision with a default is a taste sign-off in other clothes. */
export function asksForTaste(texts: readonly string[]): boolean {
  return texts.some((text) => TASTE_TEXT.test(text) || /\bsign[\s-]?off\b/i.test(text));
}
