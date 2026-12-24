/** The screenshots a dock form holds: their previews, and the button that picks more. */
import { useEffect, useRef, useState } from "react";
import { Icon } from "@/components/ui/icon";
import { SHOT_LIMIT, SHOT_TYPES } from "./task-screenshots";

function Preview({ file, busy, onRemove }: { file: File; busy: boolean; onRemove: () => void }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    const next = URL.createObjectURL(file);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [file]);
  return (
    <li className="relative h-16 w-24">
      {url === null ? null : <img src={url} alt={file.name} className="size-full rounded-lg border border-border bg-background object-cover" />}
      <button
        type="button"
        aria-label={`Remove ${file.name}`}
        title="Remove"
        disabled={busy}
        onClick={onRemove}
        className="absolute -right-1.5 -top-1.5 flex size-5 items-center justify-center rounded-full border border-border bg-popover text-muted-foreground shadow-sm after:absolute after:-inset-2 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
      >
        <Icon name="X" aria-hidden="true" className="size-3" />
      </button>
    </li>
  );
}

export function DockShots({
  shots,
  problem,
  busy,
  onAdd,
  onRemove,
}: {
  shots: readonly File[];
  /** Why the last image was left out. */
  problem: string | null;
  busy: boolean;
  onAdd: (files: File[]) => void;
  onRemove: (file: File) => void;
}) {
  const picker = useRef<HTMLInputElement | null>(null);
  return (
    <div className="pt-2">
      {shots.length > 0 ? (
        <ul aria-label="Screenshots" className="flex flex-wrap gap-2.5 px-1 pb-2.5 pt-1">
          {shots.map((file, index) => (
            <Preview key={`${index}:${file.name}:${file.lastModified}`} file={file} busy={busy} onRemove={() => onRemove(file)} />
          ))}
        </ul>
      ) : null}
      <input
        ref={picker}
        type="file"
        accept={SHOT_TYPES.join(",")}
        multiple
        hidden
        onChange={(event) => {
          onAdd([...(event.target.files ?? [])]);
          // Cleared, so picking a file again after removing it counts as a change.
          event.target.value = "";
        }}
      />
      <div className="flex items-center gap-2 px-1">
        <button
          type="button"
          disabled={busy || shots.length >= SHOT_LIMIT}
          onClick={() => picker.current?.click()}
          className="inline-flex h-8 items-center rounded-full border border-border px-3 text-xs font-medium text-foreground transition-colors duration-150 ease-out hover:bg-state-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 motion-reduce:transition-none max-md:h-11 max-md:px-4 max-md:text-sm"
        >
          Add screenshots
        </button>
        <span className="text-xs text-muted-foreground max-md:hidden pointer-coarse:hidden">or paste or drop them here</span>
      </div>
      {problem === null ? null : (
        <p role="alert" className="px-1 pt-1.5 text-xs text-destructive">
          {problem}
        </p>
      )}
    </div>
  );
}
