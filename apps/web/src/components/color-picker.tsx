"use client";

import { Input } from "@track0/ui/components/input";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@track0/ui/components/popover";
import { CheckIcon } from "lucide-react";
import { useState } from "react";

/** Two rows of eight: saturated hues, then softer ones and neutrals. */
export const COLOR_SWATCHES = [
  "#eb5757",
  "#f2994a",
  "#f2c94c",
  "#4cb782",
  "#26b5ce",
  "#5e6ad2",
  "#bb87fc",
  "#e86fb1",
  "#b5544c",
  "#c27c3a",
  "#a8a14a",
  "#3f8f68",
  "#3b82b0",
  "#7c83c9",
  "#95a2b3",
  "#6b7280",
];

const HEX_COLOR = /^#?[0-9a-f]{6}$/iu;

/** `#rrggbb` in lower case, or null when the text isn't a full hex color. */
function normalizeHex(text: string) {
  const trimmed = text.trim();
  if (!HEX_COLOR.test(trimmed)) {
    return null;
  }
  return `#${trimmed.replace("#", "").toLowerCase()}`;
}

/**
 * A swatch that opens a palette, with a hex field for any other color.
 * `onChange` fires once per choice, not on every step of a drag, so each
 * pick is a single save.
 */
export function ColorPicker({
  value,
  onChange,
  label,
  disabled,
}: {
  value: string;
  onChange: (color: string) => void;
  /** What the color belongs to, for screen readers ("Color of Bug"). */
  label: string;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(value);
  const current = value.toLowerCase();

  const choose = (color: string) => {
    setOpen(false);
    if (color !== current) {
      onChange(color);
    }
  };

  const commitDraft = () => {
    const color = normalizeHex(draft);
    if (color) {
      choose(color);
    } else {
      setDraft(value);
    }
  };

  return (
    <Popover
      onOpenChange={(next) => {
        setOpen(next);
        setDraft(value);
      }}
      open={open}
    >
      <PopoverTrigger
        aria-label={`${label}: ${current}`}
        className="ring-foreground/15 focus-visible:ring-ring/50 size-5 shrink-0 cursor-pointer rounded-md ring-1 transition-shadow outline-none ring-inset hover:ring-2 focus-visible:ring-3 disabled:cursor-default disabled:opacity-60"
        disabled={disabled}
        style={{ backgroundColor: value }}
      />
      <PopoverContent className="grid w-[15.5rem] gap-2.5 p-2.5">
        <div className="grid grid-cols-8 gap-1.5">
          {COLOR_SWATCHES.map((color) => (
            <button
              aria-label={color}
              aria-pressed={color === current}
              className="ring-foreground/15 focus-visible:ring-ring/50 flex size-6 items-center justify-center rounded-md ring-1 transition-transform outline-none ring-inset hover:scale-110 focus-visible:ring-3 motion-reduce:transition-none"
              key={color}
              onClick={() => choose(color)}
              style={{ backgroundColor: color }}
              type="button"
            >
              {color === current ? (
                <CheckIcon className="size-3.5 text-white drop-shadow" />
              ) : null}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-2 border-t pt-2.5">
          <span
            aria-hidden
            className="ring-foreground/15 size-6 shrink-0 rounded-md ring-1 ring-inset"
            style={{ backgroundColor: normalizeHex(draft) ?? value }}
          />
          <Input
            aria-invalid={normalizeHex(draft) ? undefined : true}
            aria-label="Hex color"
            className="h-7 font-mono text-xs"
            maxLength={7}
            onBlur={commitDraft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                commitDraft();
              }
            }}
            spellCheck={false}
            value={draft}
          />
        </div>
      </PopoverContent>
    </Popover>
  );
}
