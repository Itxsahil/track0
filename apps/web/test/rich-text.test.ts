import { describe, expect, test } from "bun:test";
import { createHeadlessEditor } from "@lexical/headless";
import { $getRoot } from "lexical";

import {
  $exportMarkdown,
  $importMarkdown,
  RICH_TEXT_NODES,
} from "../src/lib/rich-text";

/** Loads Markdown into an editor the way the rich-text editor does, and writes it back. */
function roundTrip(markdown: string): { markdown: string; text: string } {
  const editor = createHeadlessEditor({
    nodes: RICH_TEXT_NODES,
    onError: (error) => {
      throw error;
    },
  });
  editor.update(() => $importMarkdown(markdown), { discrete: true });
  return editor.getEditorState().read(() => ({
    markdown: $exportMarkdown(),
    text: $getRoot().getTextContent(),
  }));
}

describe("rich-text editor Markdown", () => {
  // What people and agents already write in descriptions and comments
  // must survive being opened and saved in the editor.
  const unchanged: Record<string, string> = {
    paragraphs: "First paragraph.\n\nSecond paragraph\nwith a soft line break.",
    inline:
      "Some **bold**, *italic*, ~~struck~~, `code` and a [link](https://example.com).",
    headings: "# Title\n\n## Section\n\ntext",
    numbered: "1. first\n2. second\n3. third",
    checklist: "- [ ] todo\n- [x] done",
    quote: "> quoted\n> text",
    codeBlock: "```ts\nconst a = 1;\n\nconst b = 2;\n```",
    table: "| a | b |\n| --- | --- |\n| 1 | 2 |",
    bareUrl: "See https://example.com for more.",
  };
  for (const [name, markdown] of Object.entries(unchanged)) {
    test(`keeps ${name} as written`, () => {
      expect(roundTrip(markdown).markdown).toBe(markdown);
    });
  }

  test("indents nested lists by four spaces, which renders the same", () => {
    expect(roundTrip("- one\n  - nested\n- two").markdown).toBe(
      "- one\n    - nested\n- two"
    );
  });

  test("escapes Markdown symbols in plain text, so they stay literal", () => {
    const result = roundTrip("snake\\_case and 2 \\* 3");
    expect(result.text).toBe("snake_case and 2 * 3");
    expect(result.markdown).toBe("snake\\_case and 2 \\* 3");
  });

  test("an empty editor saves as an empty string", () => {
    expect(roundTrip("").markdown).toBe("");
  });
});
