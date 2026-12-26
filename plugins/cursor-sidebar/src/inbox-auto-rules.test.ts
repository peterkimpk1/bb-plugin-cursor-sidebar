import assert from "node:assert/strict";
import { test } from "node:test";
import { reservedApproval, waitsForAnswer } from "./inbox-auto-rules";

const rule = (title: string, request = "") => reservedApproval({ title, request, summary: "" });

test("one more code review is approved, whatever it reviews", () => {
  for (const title of [
    "Approve a fourth review for the new right sheet? The last one found 3 real problems, now fixed",
    "Decision: allow a fifth review of the payments page (PR #1)?",
    "Approve one more review read for the email or message layout",
    "Decision: run a third and last review on the redesign so its fix can ship?",
    "Approve one extra covering review for the demo",
  ]) assert.equal(rule(title), null, title);
  assert.equal(rule("Approve a sixth review of the sales menu", "You already gave your taste sign-off."), null);
});

test("a second ask beside the review, a sign-off, or a pick still waits", () => {
  assert.equal(rule("Approve one more review of the menu and send the team email"), "owner-words");
  assert.equal(rule("Allow a fourth review of the menu, delete the old rows"), "owner-words");
  assert.equal(rule("One more review of the menu: sign off on the look?"), "taste");
  assert.equal(rule("Decision: run a fourth review of the menu, or park it?"), "not-a-yes");
});

test("a default that only waits for an answer is not one to take", () => {
  for (const pick of [
    "Hold `NM-1` unsealed until Peter selects Option 1 or Option 2.",
    "Keep the merge blocked and do not run a sixth review without Peter's explicit approval.",
    "Hold the unchanged candidate pending explicit authorization.",
    "hold until Emma confirms",
  ]) assert.equal(waitsForAnswer(pick), true, pick);
  for (const pick of ["Hold #5422 and review the calculations together with the drawer", "A. Run the review once more on the same commit", "Ship without the badge"]) {
    assert.equal(waitsForAnswer(pick), false, pick);
  }
});

test("extra reviews have no limit", () => {
  for (const title of [
    "Approve a sixth review of the sales menu? (PR #5159)",
    "Approve a seventh review of PR #5695?",
    "Approve a ninth and last review of PR #5579?",
    "Approve an eleventh review of PR #5579, now a smaller part 1?",
    "run review 11 (an eleventh review) on PR #5052 after its source conflict with main?",
    "Approve a twelfth review of PR #5579, without the \u2265 guess?",
    "Allow a 21st review of the payments page?",
    "Approve a thirteenth review of the invoice import?",
  ]) assert.equal(rule(title), null, title);
  assert.equal(rule("Approve a twelfth review of the menu and send the team email"), "owner-words");
  assert.equal(rule("Merge PR #1 without a twelfth review?"), "owner-words");
});

test("shipping with a review's findings still open waits for the owner", () => {
  for (const title of [
    "ship page help with four small known limits, with no more reviews? (PR #5021)",
    "accept three known limits for long sales documents and finish? (PR #5298)",
    "Approve the new right sheet on its tests, without a clean review?",
    "Merge PR #1 and skip the last review?",
    "Merge the type sizes work without a finished review? (PS-F4, NM-2146)",
  ]) assert.equal(rule(title), "owner-words", title);
  for (const title of [
    "Approve fixing five review findings on NM-4366 (service speed-up) and a fourth review?",
    "allow one more review of the METRC matching speedup, since the clean fourth one did not count (NM-4355)?",
    "fix one P1 and allow a fourth review for the METRC matching speedup (NM-4355)?",
  ]) assert.equal(rule(title), null, title);
});

test("a request to accept a serious finding waits, even when the title does not say so", () => {
  const title = "let a query already running finish after temporary access expires? (PR #5510)";
  assert.equal(rule(title, "The cross-model review rated it P0, because access is denied at expiry."), "owner-words");
  assert.equal(rule(title, "If you approve: the finding is recorded as accepted for the seven tables."), "owner-words");
  assert.equal(rule(title, "Yes: I record all four as accepted, then push."), "owner-words");
  assert.equal(rule(title, "The review found one P1. It is fixed, and its test passes."), null);
  assert.equal(rule("Approve a fifth review of PR #1?", "The fourth review rated it P1. It is fixed."), null);
});

test("an extra review is allowed by the owner's rule, even when the agent asks for the owner's words", () => {
  const line = "This has no default.\n\nOwner words: required\nAsker: thr_a";
  for (const title of [
    "allow a sixth review of the Ledger drawer's cost card, part 1 of 4 (NM-4460)?",
    "Run a fourth review on the new badges, stats and table rows? (PS-F6, PR #5572)",
    "allow a 5th review of PR #5455, needed only because it must merge current main?",
    "allow a sixth, last review of the METRC matching speedup (NM-4355)?",
    "allow a seventh review of PR #5455?",
    "Approve a twelfth review of PR #5579?",
    "allow one more review of the drawer?",
    "fix four review findings on the Ledger Products PR, then up to two more reviews? (PR #5487)",
  ]) assert.equal(rule(title, line), null, title);
  for (const title of [
    "Merge the last change before its review?",
    "Merge the type sizes work without a finished review?",
    "one review of the security fix in the git hooks change (NM-4334)?",
    "Approve a fourth review of the menu and send the team email",
  ]) assert.equal(rule(title, line), "owner-words", title);
});

test("a review of invoice or payment code is still a review", () => {
  assert.equal(rule("allow one more review of the production jobs and invoice import change? (NM-4369, PR #5465)"), null);
  assert.equal(rule("allow one last review, by Gemini, of the production jobs and invoice import change?"), null);
  assert.equal(rule("allow one more review of the menu and then email the client?"), "owner-words");
});

test("the size of a pull request needs no owner", () => {
  assert.equal(rule("Approve PR #5159 (share the sales menu) above the 2,500-line size limit"), null);
  assert.equal(rule("may the Dashboard PR stay one PR at 4,744 changed lines? (PR #4883)"), null);
});
