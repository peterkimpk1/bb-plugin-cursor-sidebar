import assert from "node:assert/strict";
import { test } from "node:test";
import { followPath, rememberedKind, rememberInboxItem, returnLabel, type InboxReturn } from "./inbox-return";

const ITEM = "/plugins/cursor-sidebar/inbox/item/task%3A01MAF";
const walk = (...paths: string[]): InboxReturn =>
  paths.slice(1).reduce((state, path) => followPath(state, path, "cursor-sidebar"), { path: paths[0]!, itemId: null } as InboxReturn);

test("a task opened from an Inbox item leads back to that item, also after opening another task", () => {
  assert.equal(walk(ITEM, "/plugins/tasks/tasks/task/NM-1").itemId, "task:01MAF");
  assert.equal(walk(ITEM, "/plugins/tasks/tasks/task/NM-1", "/plugins/tasks/tasks/task/NM-2").itemId, "task:01MAF");
});

test("leaving Tasks forgets the way back, and Tasks opened from anywhere else has none", () => {
  assert.equal(walk(ITEM, "/plugins/tasks/tasks/task/NM-1", "/threads/thr_1", "/plugins/tasks/tasks").itemId, null);
  assert.equal(walk("/plugins/cursor-sidebar/inbox/approve", "/plugins/tasks/tasks/task/NM-1").itemId, null);
  assert.equal(walk("/plugins/other/inbox/item/x", "/plugins/tasks/tasks/task/NM-1").itemId, null);
});

test("the way back is named after the item it leads to", () => {
  rememberInboxItem("task:a", "approve");
  assert.equal(returnLabel(rememberedKind("task:a")), "Back to approval");
  assert.equal(returnLabel(rememberedKind("task:b")), "Back to the Inbox item");
});
