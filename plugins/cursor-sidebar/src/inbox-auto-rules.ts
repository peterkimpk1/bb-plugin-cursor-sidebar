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

export type Reserved = "taste" | "owner-words" | "not-a-yes";

/** Why an approval must wait for the owner; null when Auto may approve it. */
export function reservedApproval(row: { title: string; request: string; summary: string }): Reserved | null {
  const text = `${row.request}\n${row.summary}`;
  if (TASTE_TITLE.test(row.title) || TASTE_TEXT.test(text)) return "taste";
  if (RESERVED.test(row.title) || RESERVED_TEXT.test(text) || OWNER_WORDS_LINE.test(text)) return "owner-words";
  if (NOT_A_YES.test(row.title)) return "not-a-yes";
  return null;
}

/** Whether a question or a decision with a default is a taste sign-off in other clothes. */
export function asksForTaste(texts: readonly string[]): boolean {
  return texts.some((text) => TASTE_TEXT.test(text) || /\bsign[\s-]?off\b/i.test(text));
}
