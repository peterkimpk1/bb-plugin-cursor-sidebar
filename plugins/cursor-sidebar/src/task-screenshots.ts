/**
 * Screenshots that go with an answer. They are kept as attachments of the task,
 * uploaded the way the Tasks page does it, and the answer links to them, so the
 * asking thread reads where they are in the same message.
 */
export const SHOT_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp", "image/avif"];
export const SHOT_LIMIT = 6;
/** What Tasks accepts for one attachment. */
const SHOT_MAX_BYTES = 25 * 1024 * 1024;
/** An answer holds 4,000 characters; the rest is room for the links to six screenshots. */
export const NOTE_LIMIT_WITH_SHOTS = 3000;

export interface TaskShot {
  id: string;
  name: string;
}

/** Adds what was pasted, dropped or picked, and says why anything was left out. */
export function addShots(held: readonly File[], added: readonly File[]): { shots: File[]; problem: string | null } {
  const images = added.filter((file) => SHOT_TYPES.includes(file.type));
  const fitting = images.filter((file) => file.size <= SHOT_MAX_BYTES);
  const shots = [...held, ...fitting].slice(0, SHOT_LIMIT);
  const problem =
    images.length < added.length
      ? "Only PNG, JPEG, GIF, WebP and AVIF images can be attached."
      : fitting.length < images.length
        ? "An image over 25 MB was left out."
        : held.length + fitting.length > SHOT_LIMIT
          ? `Up to ${SHOT_LIMIT} screenshots fit on one answer.`
          : null;
  return { shots, problem };
}

const DOWNLOAD = "/api/v1/plugins/tasks/http/attachments/download?attachmentId=";

/** The note as it is recorded: the words, then each screenshot, then how an agent opens one. */
export function noteWithShots(note: string, shots: readonly TaskShot[]): string {
  if (shots.length === 0) return note;
  const lead = `${shots.length === 1 ? "1 screenshot is" : `${shots.length} screenshots are`} attached to this task.`;
  const links = shots.map((shot) => `![${shot.name}](${DOWNLOAD}${encodeURIComponent(shot.id)})`).join("\n");
  return [note, lead, links, "To open one: `bb tasks attachment get <attachmentId> --out <path>`"].filter((part) => part !== "").join("\n\n");
}

/** The note without its links, for a list that shows an answer as a line of text. */
export function withoutShotLinks(said: string): string {
  return said
    .replace(/^!\[[^\]]*\]\(\/api\/v1\/plugins\/tasks\/http\/attachments\/download\?[^)]*\)$/gm, "")
    .replace(/^To open one: `bb tasks attachment get .*$/m, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** A name that is safe inside a Markdown link, and short enough for six of them. */
function shotName(file: File, index: number): string {
  const dot = file.name.lastIndexOf(".");
  const stem = (dot > 0 ? file.name.slice(0, dot) : file.name).replace(/[^\p{L}\p{N}._-]+/gu, " ").trim().slice(0, 40).trim();
  const extension = file.type.slice("image/".length).replace("jpeg", "jpg");
  // Every pasted screenshot is called "image", so those are told apart by number.
  return `${stem === "" || stem === "image" ? `screenshot-${index + 1}` : stem}.${extension}`;
}

/** What each file became, so an answer sent again after an error does not attach it twice. */
const uploaded = new WeakMap<File, { taskId: string; shot: TaskShot }>();

export async function uploadShots(taskId: string, files: readonly File[]): Promise<TaskShot[]> {
  const granted = await fetch("/api/v1/plugins/tasks/token", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  const token = ((await granted.json().catch(() => null)) as { token?: unknown } | null)?.token;
  if (!granted.ok || typeof token !== "string") throw new Error("BB Tasks did not accept the screenshots, so nothing was sent.");
  return Promise.all(
    files.map(async (file, index) => {
      const before = uploaded.get(file);
      if (before?.taskId === taskId) return before.shot;
      const name = shotName(file, index);
      const query = new URLSearchParams({ taskId, fileName: name, mime: file.type });
      const response = await fetch(`/api/v1/plugins/tasks/http/attachments/upload?${query.toString()}`, {
        method: "POST",
        headers: { "x-bb-plugin-token": token },
        body: file,
      });
      const result = (await response.json().catch(() => null)) as { attachmentId?: unknown; error?: unknown } | null;
      if (!response.ok || typeof result?.attachmentId !== "string") {
        throw new Error(`${name} was not attached, so nothing was sent${typeof result?.error === "string" ? `: ${result.error}` : "."}`);
      }
      const shot = { id: result.attachmentId, name };
      uploaded.set(file, { taskId, shot });
      return shot;
    }),
  );
}
