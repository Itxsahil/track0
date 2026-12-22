/**
 * TQL, track0's query language: `assignee:me label:bug,regression
 * -state:Done due:<2027-01-01 "login fails"`.
 *
 * - `key:value` filters; `key:a,b` matches either value.
 * - `key:>v`, `key:>=v`, `key:<v`, `key:<=v` compare numbers and dates.
 * - Quote keys or values with spaces: `state:"In Progress"`.
 * - Words without a key search titles and descriptions.
 * - Terms next to each other must all match. `OR` matches either side,
 *   `-term` or `NOT term` excludes, and parentheses group.
 *
 * This file only parses; `compile.ts` turns the tree into SQL.
 */

import type { Span } from "./errors";
import { TqlError } from "./errors";

export type Comparison = "=" | ">" | ">=" | "<" | "<=";

/** `key:value` (or a bare word, with key null). */
export interface TermNode extends Span {
  key: string | null;
  kind: "term";
  op: Comparison;
  values: string[];
}

export type QueryNode =
  | TermNode
  | ({ kind: "and"; items: QueryNode[] } & Span)
  | ({ kind: "or"; items: QueryNode[] } & Span)
  | ({ kind: "not"; item: QueryNode } & Span);

export const MAX_QUERY_LENGTH = 1000;
const MAX_TERMS = 50;
const MAX_DEPTH = 10;

/** Characters that end a bare word or value. */
const BREAKS = new Set([" ", "\t", "\n", "\r", "(", ")", ","]);
const OPERATORS: Comparison[] = [">=", "<=", ">", "<"];
const SPACE = /\s/u;
const KEYWORD = /^(?<word>and|or|not)(?=[\s()]|$)/iu;

class Parser {
  private depth = 0;
  private pos = 0;
  private terms = 0;
  private readonly text: string;

  constructor(text: string) {
    this.text = text;
  }

  parse(): QueryNode | null {
    this.skipSpace();
    if (this.atEnd()) {
      return null;
    }
    const node = this.parseOr();
    this.skipSpace();
    if (!this.atEnd()) {
      // The only way to stop early is a stray closing parenthesis.
      throw new TqlError("There's a ) without a matching (", {
        start: this.pos,
        end: this.pos + 1,
      });
    }
    return node;
  }

  private atEnd() {
    return this.pos >= this.text.length;
  }

  private peek() {
    return this.text[this.pos] ?? "";
  }

  private skipSpace() {
    while (!this.atEnd() && SPACE.test(this.peek())) {
      this.pos += 1;
    }
  }

  /** The keyword (AND, OR, NOT) at the cursor, if a whole word is one. */
  private keywordAhead(): "and" | "or" | "not" | null {
    const match = KEYWORD.exec(this.text.slice(this.pos));
    const word = match?.groups?.word?.toLowerCase();
    return word === "and" || word === "or" || word === "not" ? word : null;
  }

  private parseOr(): QueryNode {
    const start = this.pos;
    const items = [this.parseAnd()];
    while (true) {
      this.skipSpace();
      if (this.keywordAhead() !== "or") {
        break;
      }
      this.pos += 2;
      this.skipSpace();
      if (this.atEnd() || this.peek() === ")") {
        throw new TqlError("OR needs something after it", {
          start: this.pos - 2,
          end: this.pos,
        });
      }
      items.push(this.parseAnd());
    }
    return items.length === 1 && items[0]
      ? items[0]
      : { kind: "or", items, start, end: this.pos };
  }

  private parseAnd(): QueryNode {
    const start = this.pos;
    const items: QueryNode[] = [];
    while (true) {
      this.skipSpace();
      if (this.atEnd() || this.peek() === ")") {
        break;
      }
      const keyword = this.keywordAhead();
      if (keyword === "or") {
        break;
      }
      if (keyword === "and") {
        if (items.length === 0) {
          throw new TqlError("AND needs something before it", {
            start: this.pos,
            end: this.pos + 3,
          });
        }
        this.pos += 3;
        continue;
      }
      items.push(this.parseUnary());
    }
    if (items.length === 0) {
      throw new TqlError("Expected a filter here", {
        start: this.pos,
        end: this.pos + 1,
      });
    }
    return items.length === 1 && items[0]
      ? items[0]
      : { kind: "and", items, start, end: this.pos };
  }

  private parseUnary(): QueryNode {
    const start = this.pos;
    if (this.keywordAhead() === "not") {
      this.pos += 3;
      this.skipSpace();
      return this.negate(start);
    }
    const next = this.text[this.pos + 1] ?? "";
    if (this.peek() === "-" && next !== "" && !BREAKS.has(next)) {
      this.pos += 1;
      return this.negate(start);
    }
    if (this.peek() === "(") {
      return this.parseGroup();
    }
    return this.parseTerm();
  }

  private negate(start: number): QueryNode {
    if (this.atEnd() || this.peek() === ")") {
      throw new TqlError("NOT needs something after it", {
        start,
        end: this.pos,
      });
    }
    const item = this.parseUnary();
    return { kind: "not", item, start, end: this.pos };
  }

  private parseGroup(): QueryNode {
    const open = this.pos;
    this.depth += 1;
    if (this.depth > MAX_DEPTH) {
      throw new TqlError(`Parentheses can nest at most ${MAX_DEPTH} deep`, {
        start: open,
        end: open + 1,
      });
    }
    this.pos += 1;
    this.skipSpace();
    if (this.peek() === ")") {
      throw new TqlError("Empty parentheses", {
        start: open,
        end: this.pos + 1,
      });
    }
    const node = this.parseOr();
    this.skipSpace();
    if (this.peek() !== ")") {
      throw new TqlError("This ( is never closed", {
        start: open,
        end: open + 1,
      });
    }
    this.pos += 1;
    this.depth -= 1;
    return node;
  }

  /** A quoted string, or a bare run of characters up to a break or `:`. */
  private readPiece(stopAtColon: boolean): { quoted: boolean; text: string } {
    if (this.peek() === '"') {
      const start = this.pos;
      this.pos += 1;
      let text = "";
      while (!this.atEnd() && this.peek() !== '"') {
        if (this.peek() === "\\" && this.text[this.pos + 1] === '"') {
          this.pos += 1;
        }
        text += this.peek();
        this.pos += 1;
      }
      if (this.atEnd()) {
        throw new TqlError("This quote is never closed", {
          start,
          end: start + 1,
        });
      }
      this.pos += 1;
      return { quoted: true, text };
    }
    let text = "";
    while (
      !(
        this.atEnd() ||
        BREAKS.has(this.peek()) ||
        (stopAtColon && this.peek() === ":")
      )
    ) {
      text += this.peek();
      this.pos += 1;
    }
    return { quoted: false, text };
  }

  private parseTerm(): TermNode {
    const start = this.pos;
    this.terms += 1;
    if (this.terms > MAX_TERMS) {
      throw new TqlError(`A query can have at most ${MAX_TERMS} filters`, {
        start,
        end: this.text.length,
      });
    }
    const first = this.readPiece(true);
    if (this.peek() !== ":") {
      if (!(first.quoted || first.text)) {
        throw new TqlError(`Unexpected "${this.peek()}"`, {
          start,
          end: this.pos + 1,
        });
      }
      return {
        kind: "term",
        key: null,
        op: "=",
        values: [first.text],
        start,
        end: this.pos,
      };
    }
    if (!first.text.trim()) {
      throw new TqlError("A filter needs a name before the colon", {
        start,
        end: this.pos + 1,
      });
    }
    this.pos += 1;
    let op: Comparison = "=";
    for (const candidate of OPERATORS) {
      if (this.text.startsWith(candidate, this.pos)) {
        op = candidate;
        this.pos += candidate.length;
        break;
      }
    }
    const values: string[] = [];
    while (true) {
      const valueStart = this.pos;
      const value = this.readPiece(false);
      if (!(value.quoted || value.text)) {
        throw new TqlError(`${first.text}: needs a value`, {
          start,
          end: Math.max(valueStart, this.pos),
        });
      }
      values.push(value.text);
      if (this.peek() !== ",") {
        break;
      }
      this.pos += 1;
    }
    if (op !== "=" && values.length > 1) {
      throw new TqlError(`${first.text}:${op} takes one value`, {
        start,
        end: this.pos,
      });
    }
    return {
      kind: "term",
      key: first.text.trim().toLowerCase(),
      op,
      values,
      start,
      end: this.pos,
    };
  }
}

/** Parses a TQL query; null for an empty one. Throws TqlError. */
export function parseQuery(text: string): QueryNode | null {
  if (text.length > MAX_QUERY_LENGTH) {
    throw new TqlError(
      `A query can be at most ${MAX_QUERY_LENGTH} characters`,
      { start: MAX_QUERY_LENGTH, end: text.length }
    );
  }
  return new Parser(text).parse();
}
