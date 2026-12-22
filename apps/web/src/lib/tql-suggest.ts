/**
 * Suggestions while typing a TQL query: filter names before a colon,
 * values after one. Pure functions, so the query box stays simple.
 */

export interface Vocabulary {
  cycles: string[];
  fields: { name: string; type: string; options: string[] }[];
  labels: string[];
  people: string[];
  projects: string[];
  states: string[];
  teams: { key: string; name: string }[];
}

export interface Suggestion {
  /** A short hint next to it. */
  detail?: string;
  /** The text that replaces what's typed, from `from` to the cursor. */
  insert: string;
  /** What the list shows. */
  label: string;
}

export interface Suggestions {
  from: number;
  items: Suggestion[];
}

const KEYS: [string, string][] = [
  ["assignee", "me, none or a name"],
  ["creator", "who made it"],
  ["label", "a label, or none"],
  ["state", "a state's name"],
  ["is", "open, blocked, overdue…"],
  ["priority", "urgent, high, medium, low"],
  ["sla", "breached, at-risk, on-track…"],
  ["team", "a team key"],
  ["cycle", "current, next, previous"],
  ["project", "a project, or none"],
  ["parent", "an identifier like ENG-12"],
  ["due", "a date, or <+7d"],
  ["created", "a date, or >-7d"],
  ["updated", "a date, or <-14d"],
  ["completed", "a date"],
  ["estimate", "a number, or none"],
  ["title", "words in the title"],
  ["sort", "priority, created, due…"],
];

const IS_VALUES = [
  "open",
  "closed",
  "started",
  "unstarted",
  "backlog",
  "completed",
  "canceled",
  "blocked",
  "blocking",
  "overdue",
  "triage",
  "archived",
];

const SLA_VALUES: [string, string][] = [
  ["breached", "open and past its deadline"],
  ["at-risk", "75% of the time used"],
  ["on-track", "time left"],
  ["met", "done in time"],
  ["missed", "done late"],
  ["none", "no SLA"],
];
const PRIORITIES = ["urgent", "high", "medium", "low", "none"];
const SORTS = [
  "priority",
  "created",
  "-created",
  "updated",
  "-updated",
  "due",
  "title",
  "identifier",
];
const DATES = ["today", "yesterday", "tomorrow", "-7d", "-30d", "+7d", "+30d"];
const COMPARISONS = [">=", "<=", ">", "<"];
const MAX_ITEMS = 8;
const NEEDS_QUOTES = /[\s,()":]/u;
const BREAK = /[\s(]/u;
const LEADING_QUOTE = /^"/u;
const TRAILING_QUOTE = /"$/u;
const REST_OF_WORD = /^\S*/u;

function quote(text: string) {
  return NEEDS_QUOTES.test(text) ? `"${text.replaceAll('"', '\\"')}"` : text;
}

/** Where the term under the cursor starts, ignoring spaces inside quotes. */
function termStart(text: string, caret: number) {
  let start = 0;
  let quoted = false;
  for (let index = 0; index < caret; index += 1) {
    const char = text[index] ?? "";
    if (char === '"') {
      quoted = !quoted;
    } else if (!quoted && BREAK.test(char)) {
      start = index + 1;
    }
  }
  return start;
}

/** The last comma-separated piece of a value, and where it starts. */
function lastValue(text: string, offset: number) {
  let start = 0;
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === '"') {
      quoted = !quoted;
    } else if (!quoted && char === ",") {
      start = index + 1;
    }
  }
  return { start: offset + start, text: text.slice(start) };
}

function colonOutsideQuotes(term: string) {
  let quoted = false;
  for (let index = 0; index < term.length; index += 1) {
    const char = term[index];
    if (char === '"') {
      quoted = !quoted;
    } else if (!quoted && char === ":") {
      return index;
    }
  }
  return -1;
}

const unquote = (text: string) =>
  text.replace(LEADING_QUOTE, "").replace(TRAILING_QUOTE, "");

function valuesFor(key: string, vocabulary: Vocabulary): Suggestion[] {
  const plain = (values: string[], detail?: string) =>
    values.map((value) => ({ label: value, detail, insert: quote(value) }));
  switch (key) {
    case "team":
      return vocabulary.teams.map((team) => ({
        label: team.key,
        detail: team.name,
        insert: team.key,
      }));
    case "state":
    case "status":
      return plain(vocabulary.states);
    case "assignee":
    case "creator":
    case "author":
      return [
        { label: "me", detail: "you", insert: "me" },
        { label: "none", detail: "nobody", insert: "none" },
        ...plain(vocabulary.people),
      ];
    case "label":
    case "labels":
      return [...plain(vocabulary.labels), ...plain(["none"], "no labels")];
    case "priority":
      return plain(PRIORITIES);
    case "is":
      return plain(IS_VALUES);
    case "sla":
      return SLA_VALUES.map(([label, detail]) => ({
        label,
        detail,
        insert: label,
      }));
    case "cycle":
      return [
        ...plain(["current", "next", "previous", "none"]),
        ...plain(vocabulary.cycles, "cycle"),
      ];
    case "project":
      return [...plain(vocabulary.projects), ...plain(["none"], "no project")];
    case "parent":
      return plain(["none"], "top-level issues");
    case "due":
      return [...plain(DATES), ...plain(["none"], "no due date")];
    case "created":
    case "updated":
    case "completed":
      return plain(DATES);
    case "estimate":
      return plain(["none"], "no estimate");
    case "sort":
      return plain(SORTS);
    default: {
      const field = vocabulary.fields.find(
        (entry) => entry.name.toLowerCase() === key
      );
      if (!field) {
        return [];
      }
      if (field.type === "select") {
        return [...plain(field.options), ...plain(["none"], "not set")];
      }
      if (field.type === "checkbox") {
        return plain(["yes", "no"]);
      }
      if (field.type === "date") {
        return [...plain(DATES), ...plain(["none"], "not set")];
      }
      return plain(["none"], "not set");
    }
  }
}

const startsWith = (text: string, prefix: string) =>
  text.toLowerCase().startsWith(prefix.toLowerCase());

/** What to offer for the term under the cursor; null for nothing. */
export function suggest(
  text: string,
  caret: number,
  vocabulary: Vocabulary
): Suggestions | null {
  let from = termStart(text, caret);
  // A leading - (NOT) isn't part of the filter's name.
  if (text[from] === "-") {
    from += 1;
  }
  const term = text.slice(from, caret);
  const colon = colonOutsideQuotes(term);

  if (colon === -1) {
    const typed = unquote(term);
    if (!typed) {
      return null;
    }
    const keys: Suggestion[] = [
      ...KEYS.map(([name, detail]) => ({
        label: `${name}:`,
        detail,
        insert: `${name}:`,
      })),
      ...vocabulary.fields.map((field) => ({
        label: `${field.name}:`,
        detail: "custom field",
        insert: `${quote(field.name)}:`,
      })),
    ];
    const items = keys
      .filter((item) => startsWith(item.label, typed))
      .filter((item) => item.label.toLowerCase() !== `${typed.toLowerCase()}:`)
      .slice(0, MAX_ITEMS);
    return items.length > 0 ? { from, items } : null;
  }

  const key = unquote(term.slice(0, colon)).toLowerCase();
  let rest = term.slice(colon + 1);
  let valueOffset = from + colon + 1;
  const comparison = COMPARISONS.find((op) => rest.startsWith(op));
  if (comparison) {
    rest = rest.slice(comparison.length);
    valueOffset += comparison.length;
  }
  const value = lastValue(rest, valueOffset);
  const typed = unquote(value.text);
  const items = valuesFor(key, vocabulary)
    .filter((item) => startsWith(item.label, typed))
    .filter((item) => item.label.toLowerCase() !== typed.toLowerCase())
    .slice(0, MAX_ITEMS)
    // A finished value moves on to the next filter.
    .map((item) => ({ ...item, insert: `${item.insert} ` }));
  return items.length > 0 ? { from: value.start, items } : null;
}

/** Puts a suggestion in place; returns the new text and cursor. */
export function accept(
  text: string,
  caret: number,
  from: number,
  suggestion: Suggestion
): { text: string; caret: number } {
  let after = text.slice(caret).replace(REST_OF_WORD, "");
  if (suggestion.insert.endsWith(" ") && after.startsWith(" ")) {
    after = after.slice(1);
  }
  const before = text.slice(0, from) + suggestion.insert;
  return { text: before + after, caret: before.length };
}
