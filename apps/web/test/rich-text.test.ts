import { describe, expect, test } from "bun:test";
import { MarkdownManager } from "@tiptap/markdown";

import { richTextExtensions } from "../src/lib/rich-text";

const markdown = new MarkdownManager({ extensions: richTextExtensions() });

/** Loads Markdown the way the rich-text editor does, and writes it back. */
function roundTrip(text: string): string {
  return markdown.serialize(markdown.parse(text)).trim();
}

describe("rich-text editor Markdown", () => {
  // What people and agents already write in descriptions and comments
  // must survive being opened and saved in the editor.
  const unchanged: Record<string, string> = {
    paragraphs: "First paragraph.\n\nSecond paragraph\nwith a soft line break.",
    inline:
      "Some **bold**, *italic*, ~~struck~~, `code` and a [link](https://example.com).",
    titledLink: 'A [named link](https://example.com "Title") here.',
    headings: "# Title\n\n## Section\n\n#### Small\n\ntext",
    bullets: "- one\n- two\n  - nested\n- three",
    numbered: "1. first\n2. second\n3. third",
    checklist: "- [ ] todo\n- [x] done\n  - [ ] nested",
    quote: "> quoted\n> text",
    codeBlock: "```ts\nconst a = 1;\n\nconst b = 2;\n```",
    rule: "above\n\n---\n\nbelow",
  };
  for (const [name, text] of Object.entries(unchanged)) {
    test(`keeps ${name} as written`, () => {
      expect(roundTrip(text)).toBe(text);
    });
  }

  test("keeps tables, padding their columns", () => {
    expect(roundTrip("| a | b |\n| --- | --- |\n| 1 | 2 |")).toBe(
      "| a   | b   |\n| --- | --- |\n| 1   | 2   |"
    );
  });

  test("writes a bare URL as a link to itself, which renders the same", () => {
    expect(roundTrip("See https://example.com for more.")).toBe(
      "See [https://example.com](https://example.com) for more."
    );
  });

  test("escapes Markdown symbols in plain text, so they stay literal", () => {
    const text = "snake\\_case and 2 \\* 3";
    expect(roundTrip(text)).toBe(text);
    expect(markdown.parse(text).content?.[0]?.content?.[0]?.text).toBe(
      "snake_case and 2 * 3"
    );
  });

  test("an empty editor saves as an empty string", () => {
    expect(roundTrip("")).toBe("");
  });
});
