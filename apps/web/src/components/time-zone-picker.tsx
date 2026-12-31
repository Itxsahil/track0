"use client";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@track0/ui/components/dropdown-menu";
import { Input } from "@track0/ui/components/input";
import { GlobeIcon, SearchIcon } from "lucide-react";
import { useMemo, useState } from "react";

import { triggerButton } from "@/components/issue-pickers";
import {
  listTimeZones,
  matchesTimeZone,
  timeZoneOption,
} from "@/lib/time-zones";

/** Keys the search box keeps; the rest move through the list as usual. */
const LIST_KEYS = new Set(["ArrowDown", "ArrowUp", "Escape", "Tab"]);

/**
 * Picks a team's time zone, with the same menu as the app's other pickers.
 * There are over 400 zones, so the menu opens with a search box: a city,
 * a region or an offset ("+5:30") narrows the list.
 */
export function TimeZonePicker({
  value,
  onChange,
}: {
  value: string;
  onChange: (zone: string) => void;
}) {
  const [query, setQuery] = useState("");
  const zones = useMemo(() => listTimeZones(), []);
  const shown = zones.filter((zone) => matchesTimeZone(zone, query));
  const current = timeZoneOption(value);
  const label = `${current.city} (${current.offset})`;

  return (
    <DropdownMenu onOpenChange={() => setQuery("")}>
      <DropdownMenuTrigger
        render={triggerButton("full", `Time zone: ${label}`)}
      >
        <GlobeIcon className="text-muted-foreground" />
        <span className="truncate">{label}</span>
      </DropdownMenuTrigger>
      <DropdownMenuContent className="max-h-80 w-80">
        <div className="bg-popover sticky -top-1 z-10 -mx-1 -mt-1 border-b p-1.5">
          <div className="relative">
            <SearchIcon className="text-muted-foreground pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2" />
            <Input
              aria-label="Find a time zone"
              autoFocus
              className="h-7 pl-7 text-xs"
              onChange={(event) => setQuery(event.target.value)}
              // Typing goes to the box, not to the menu's type-to-jump.
              onKeyDown={(event) => {
                if (!LIST_KEYS.has(event.key)) {
                  event.stopPropagation();
                }
              }}
              placeholder="City, region or offset (+5:30)"
              value={query}
            />
          </div>
        </div>
        <DropdownMenuGroup>
          <DropdownMenuLabel>Time zone</DropdownMenuLabel>
          <DropdownMenuRadioGroup
            onValueChange={(next) => onChange(String(next))}
            value={current.id}
          >
            {shown.map((zone) => (
              <DropdownMenuRadioItem key={zone.id} value={zone.id}>
                <span className="min-w-0 flex-1 truncate">
                  {zone.city}
                  {zone.region ? (
                    <span className="text-muted-foreground ml-1.5 text-[11px]">
                      {zone.region}
                    </span>
                  ) : null}
                </span>
                <span className="text-muted-foreground ml-2 shrink-0 text-[11px] tabular-nums">
                  {zone.offset}
                </span>
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
          {shown.length === 0 ? (
            <p className="text-muted-foreground px-2 py-3 text-center text-xs">
              No time zone matches.
            </p>
          ) : null}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
