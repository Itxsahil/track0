/** An option of a select field while it's being edited. */
export interface OptionDraft {
  color: string;
  /** The saved option's id; none for a new one. */
  id?: string;
  /** Identifies the row while editing. */
  key: string;
  name: string;
}

const OPTION_COLORS = [
  "#ef4444",
  "#f59e0b",
  "#22c55e",
  "#0ea5e9",
  "#8b5cf6",
  "#95a2b3",
] as const;

/** A new option, in the next color along. */
export function newOption(index: number, name = ""): OptionDraft {
  return {
    key: crypto.randomUUID(),
    name,
    color: OPTION_COLORS[index % OPTION_COLORS.length] ?? "#95a2b3",
  };
}

/** What to save: new rows left blank don't count. */
export function filledOptions(options: readonly OptionDraft[]) {
  return options
    .filter((option) => option.id || option.name.trim())
    .map(({ key: _key, ...option }) => ({
      ...option,
      name: option.name.trim(),
    }));
}

/**
 * Why these options can't be saved yet, or null. A saved option with its
 * name cleared is a problem rather than a removal, because removing one
 * clears it from issues; that takes the remove button.
 */
export function optionsProblem(options: readonly OptionDraft[]): string | null {
  const filled = filledOptions(options);
  if (filled.length === 0) {
    return "Add at least one option";
  }
  const seen = new Set<string>();
  for (const { name } of filled) {
    if (!name) {
      return "Every option needs a name";
    }
    if (seen.has(name.toLowerCase())) {
      return `“${name}” is listed twice`;
    }
    seen.add(name.toLowerCase());
  }
  return null;
}
