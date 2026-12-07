import { Icon } from "@/components/ui/icon";

/**
 * The Discord mark and channel at the head of a row's second line, for a run
 * the Discord plugin started (NM-3625). It sits where the machine glyph and
 * provider logo sit, sized the same, and the channel is a record id, never a
 * name or message from Discord.
 */
export function DiscordChannelMark({ channel, last }: { channel: string; last: boolean }) {
  return (
    <span data-discord-channel={channel} className="cs-discord-mark">
      <Icon name="Discord" aria-hidden="true" className="cs-discord-glyph" />
      <span translate="no">#{channel}</span>
      {last ? null : " · "}
    </span>
  );
}
