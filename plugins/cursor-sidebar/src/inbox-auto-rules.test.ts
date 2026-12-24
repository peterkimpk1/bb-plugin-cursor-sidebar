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
  assert.equal(rule("Approve a fourth review of the menu", "Owner words: required"), "owner-words");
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
