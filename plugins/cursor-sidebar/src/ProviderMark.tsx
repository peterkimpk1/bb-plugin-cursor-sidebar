import { useId, useSyncExternalStore } from "react";
import { experimental_useProviders as useProviders } from "@get-bb/plugin-sdk/app";
import { cn } from "@/lib/utils";

/**
 * The agent provider's logo (Claude, Cursor, Codex, ...) before a thread
 * title, drawn as a tinted mask of the logo bb serves for that provider.
 * A provider with no logo draws its built-in mark when it has one, else
 * nothing; nothing draws while the directory loads.
 */
export function ProviderMark({ providerId, className }: { providerId: string; className?: string }) {
  const { providers } = useProviders();
  const dark = useDarkTheme();
  const provider = providers.find((entry) => entry.id === providerId);
  if (provider !== undefined && !provider.logoUrl && providerId in BUILT_IN_MARKS) {
    const Mark = BUILT_IN_MARKS[providerId]!;
    return <Mark label={provider.displayName} className={className} />;
  }
  if (!provider?.logoUrl) return null;
  const tint = provider.strings?.iconTint ?? null;
  const mask = `url("${provider.logoUrl}") center / contain no-repeat`;
  return (
    <span
      role="img"
      aria-label={provider.displayName}
      title={provider.displayName}
      className={cn("cs-provider-mark pointer-events-none inline-block size-3.5 shrink-0", className)}
      style={{
        backgroundColor: tint ? (dark ? tint.dark : tint.light) : "currentColor",
        mask,
        WebkitMask: mask,
      }}
    />
  );
}

/**
 * Gemini's four-point sparkle in its blue-to-violet, for Antigravity, which
 * serves no logo of its own and runs Gemini models.
 */
function GeminiSparkle({ label, className }: { label: string; className?: string }) {
  const gradient = `cs-gemini-${useId().replace(/:/g, "")}`;
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox="0 0 24 24"
      className={cn("cs-provider-mark pointer-events-none inline-block size-3.5 shrink-0", className)}
    >
      <title>{label}</title>
      <defs>
        <linearGradient id={gradient} x1="3" y1="21" x2="21" y2="3" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#4893fc" />
          <stop offset="0.6" stopColor="#7c7ff0" />
          <stop offset="1" stopColor="#c47bd8" />
        </linearGradient>
      </defs>
      <path
        fill={`url(#${gradient})`}
        d="M12 1.5c.5 5.4 4.7 9.9 10.5 10.5-5.8.6-10 5.1-10.5 10.5-.5-5.4-4.7-9.9-10.5-10.5C7.3 11.4 11.5 6.9 12 1.5Z"
      />
    </svg>
  );
}

/** Marks for providers whose BB entry has no logo, by provider id. */
const BUILT_IN_MARKS: Record<string, (props: { label: string; className?: string }) => React.JSX.Element> = {
  "acp-antigravity": GeminiSparkle,
};

const themeListeners = new Set<() => void>();
let themeObserver: MutationObserver | null = null;

function subscribeTheme(listener: () => void): () => void {
  themeListeners.add(listener);
  if (themeObserver === null) {
    themeObserver = new MutationObserver(() => {
      for (const notify of themeListeners) notify();
    });
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
  }
  return () => {
    themeListeners.delete(listener);
    if (themeListeners.size === 0) {
      themeObserver?.disconnect();
      themeObserver = null;
    }
  };
}

function readDarkTheme(): boolean {
  return document.documentElement.classList.contains("dark");
}

function useDarkTheme(): boolean {
  return useSyncExternalStore(subscribeTheme, readDarkTheme, () => false);
}
