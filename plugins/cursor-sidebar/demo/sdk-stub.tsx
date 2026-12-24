// The demo's stand-in for `@get-bb/plugin-sdk/app`: the page itself takes
// everything through `InboxHost`, so all it needs from BB is an icon component.
import {
  Alert02Icon,
  ArrowDown01Icon,
  ArrowLeft01Icon,
  ArrowRight01Icon,
  ArrowUp01Icon,
  BotIcon,
  BubbleChatAddIcon,
  BubbleChatIcon,
  Cancel01Icon,
  CheckListIcon,
  CheckmarkCircle02Icon,
  FolderIcon,
  Search01Icon,
  Settings01Icon,
  Tick02Icon,
  WorkflowCircle03Icon,
  ZapIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import "../components/ui/icon-extended";
import { getExtendedIcons } from "../components/ui/icon-registry";

// Names BB draws itself that the plugin's own icon set does not carry.
const HOST_ONLY: Record<string, unknown> = {
  AlertTriangle: Alert02Icon,
  Bot: BotIcon,
  Check: Tick02Icon,
  ChevronDown: ArrowDown01Icon,
  ChevronLeft: ArrowLeft01Icon,
  ChevronRight: ArrowRight01Icon,
  ChevronUp: ArrowUp01Icon,
  CircleCheck: CheckmarkCircle02Icon,
  Folder: FolderIcon,
  ListTodo: CheckListIcon,
  MessageSquare: BubbleChatIcon,
  MessageSquarePlus: BubbleChatAddIcon,
  Search: Search01Icon,
  Settings: Settings01Icon,
  Workflow: WorkflowCircle03Icon,
  X: Cancel01Icon,
  Zap: ZapIcon,
};

export function experimental_Icon({ name, className }: { name: string; className?: string }) {
  const icon = (getExtendedIcons() as Record<string, unknown> | null)?.[name] ?? HOST_ONLY[name];
  if (icon === undefined) return <span className={className} data-missing-icon={name} />;
  return <HugeiconsIcon icon={icon as never} className={className} aria-hidden="true" />;
}
