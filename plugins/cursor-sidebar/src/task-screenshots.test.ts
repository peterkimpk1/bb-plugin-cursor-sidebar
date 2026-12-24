import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { readTaskAnswer } from "./inbox-answers";
import { addShots, NOTE_LIMIT_WITH_SHOTS, noteWithShots, SHOT_LIMIT, uploadShots } from "./task-screenshots";

const png = (name: string) => new File(["x"], name, { type: "image/png" });
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

/** Tasks, as far as an upload goes; `refuse` names files it turns away. */
function fakeTasks(refuse: Set<string>) {
  const uploads: URLSearchParams[] = [];
  globalThis.fetch = (async (input: string, init: RequestInit) => {
    if (input === "/api/v1/plugins/tasks/token") return Response.json({ token: "t" });
    const url = new URL(input, "http://bb");
    assert.equal(url.pathname, "/api/v1/plugins/tasks/http/attachments/upload");
    assert.equal(new Headers(init.headers).get("x-bb-plugin-token"), "t");
    if (refuse.has(url.searchParams.get("fileName")!)) return Response.json({ error: "disk full" }, { status: 500 });
    uploads.push(url.searchParams);
    return Response.json({ attachmentId: `ATT${uploads.length}` }, { status: 201 });
  }) as typeof fetch;
  return uploads;
}

test("screenshots go to the task under names that are safe in a link", async () => {
  const uploads = fakeTasks(new Set());
  const shots = await uploadShots("TASK", [png("image.png"), png("Screen [1](x).png")]);
  assert.deepEqual(shots.map((shot) => shot.name), ["screenshot-1.png", "Screen 1 x.png"]);
  assert.deepEqual(uploads.map((query) => query.get("taskId")), ["TASK", "TASK"]);
});

test("sending again after one failed attaches only the missing one", async () => {
  const refuse = new Set(["b.png"]);
  const uploads = fakeTasks(refuse);
  const files = [png("a.png"), png("b.png")];
  await assert.rejects(uploadShots("TASK", files), /b\.png was not attached, so nothing was sent: disk full/);
  refuse.clear();
  assert.equal((await uploadShots("TASK", files)).length, 2);
  assert.deepEqual(uploads.map((query) => query.get("fileName")), ["a.png", "b.png"]);
});

test("the longest note with every screenshot still fits an answer", () => {
  const shots = Array.from({ length: SHOT_LIMIT }, () => ({ id: "01MAMRTRW07PT2XVVZAPT413N9", name: `${"n".repeat(40)}.jpg` }));
  assert.ok(noteWithShots("x".repeat(NOTE_LIMIT_WITH_SHOTS), shots).length <= 4000);
  assert.equal(addShots([], Array.from({ length: SHOT_LIMIT + 1 }, (_, index) => png(`${index}.png`))).shots.length, SHOT_LIMIT);
});

test("the Answers tab reads the words and the count, not the links", () => {
  const body = `**Peter declined.** ${noteWithShots("Header is cut off", [{ id: "A", name: "a.png" }])}`;
  const read = readTaskAnswer({ approval: true, suggested: "Approve" }, [{ id: "c", kind: "user", body, createdAt: "2026-12-24T20:00:00Z" }]);
  assert.equal(read?.answer, "Declined. Header is cut off\n\n1 screenshot is attached to this task.");
});
