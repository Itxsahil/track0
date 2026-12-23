import { cn } from "@track0/ui/lib/utils";
import {
  CircleCheckIcon,
  CircleDashedIcon,
  CircleDotIcon,
  CircleIcon,
  CircleXIcon,
  MinusIcon,
  OctagonAlertIcon,
  SignalHighIcon,
  SignalLowIcon,
  SignalMediumIcon,
} from "lucide-react";
import Image from "next/image";

import type { StateCategory } from "./types";

/** Display order and labels for priorities (0 none … 1 urgent … 4 low). */
export const PRIORITIES = [
  { value: 0, label: "No priority" },
  { value: 1, label: "Urgent" },
  { value: 2, label: "High" },
  { value: 3, label: "Medium" },
  { value: 4, label: "Low" },
] as const;

export function priorityLabel(priority: number): string {
  return (
    PRIORITIES.find((entry) => entry.value === priority)?.label ?? "No priority"
  );
}

export function PriorityIcon({
  priority,
  className,
}: {
  priority: number;
  className?: string;
}) {
  const base = cn("size-4 shrink-0", className);
  switch (priority) {
    case 1:
      return <OctagonAlertIcon className={cn(base, "text-orange-500")} />;
    case 2:
      return <SignalHighIcon className={base} />;
    case 3:
      return <SignalMediumIcon className={base} />;
    case 4:
      return <SignalLowIcon className={base} />;
    default:
      return <MinusIcon className={cn(base, "text-muted-foreground")} />;
  }
}

/**
 * A color per state category, the same as a new team's default states, for
 * places that group issues from several teams by category (My issues),
 * where no one team's state colors apply.
 */
export const CATEGORY_COLORS: Record<StateCategory, string> = {
  backlog: "#95a2b3",
  unstarted: "#e2e2e2",
  started: "#f2c94c",
  completed: "#4cb782",
  canceled: "#95a2b3",
};

export function StateIcon({
  category,
  color,
  className,
}: {
  category: StateCategory;
  color?: string;
  className?: string;
}) {
  const props = { className: cn("size-4 shrink-0", className), color };
  switch (category) {
    case "backlog":
      return <CircleDashedIcon {...props} />;
    case "unstarted":
      return <CircleIcon {...props} />;
    case "started":
      return <CircleDotIcon {...props} />;
    case "completed":
      return <CircleCheckIcon {...props} />;
    case "canceled":
      return <CircleXIcon {...props} />;
    default:
      return <CircleIcon {...props} />;
  }
}

export function Avatar({
  name,
  image,
  className,
}: {
  name: string | null | undefined;
  image?: string | null;
  className?: string;
}) {
  const initials = (name ?? "?")
    .split(" ")
    .map((part) => part[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();
  if (image) {
    // unoptimized: avatars can come from any host (Google, Gravatar, …).
    return (
      <Image
        alt={name ?? ""}
        className={cn("size-5 shrink-0 rounded-full object-cover", className)}
        height={20}
        src={image}
        unoptimized
        width={20}
      />
    );
  }
  return (
    <span
      aria-hidden
      className={cn(
        "bg-muted text-muted-foreground inline-flex size-5 shrink-0 items-center justify-center rounded-full text-[9px] font-medium",
        className
      )}
    >
      {initials}
    </span>
  );
}

export function LabelDot({ color }: { color: string }) {
  return (
    <span
      aria-hidden
      className="inline-block size-2 shrink-0 rounded-full"
      style={{ backgroundColor: color }}
    />
  );
}
