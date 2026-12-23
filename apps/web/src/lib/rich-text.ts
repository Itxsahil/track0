import { CodeNode } from "@lexical/code";
import { AutoLinkNode, LinkNode } from "@lexical/link";
import { ListItemNode, ListNode } from "@lexical/list";
import type { Transformer } from "@lexical/markdown";
import {
  $convertFromMarkdownString,
  $convertToMarkdownString,
  CHECK_LIST,
  TRANSFORMERS,
} from "@lexical/markdown";
import { HeadingNode, QuoteNode } from "@lexical/rich-text";

/** The node types the editor can hold: what Markdown can express. */
export const RICH_TEXT_NODES = [
  HeadingNode,
  QuoteNode,
  ListNode,
  ListItemNode,
  CodeNode,
  LinkNode,
  AutoLinkNode,
];

/** Markdown rules for import, export and typing shortcuts (CHECK_LIST first, so "- [ ]" beats "- "). */
export const MARKDOWN_TRANSFORMERS: Transformer[] = [
  CHECK_LIST,
  ...TRANSFORMERS,
];

/** Fills the current editor (inside update()) from stored Markdown. */
export function $importMarkdown(markdown: string) {
  $convertFromMarkdownString(markdown, MARKDOWN_TRANSFORMERS, undefined, true);
}

/** The current editor's content (inside read()) as Markdown to store. */
export function $exportMarkdown(): string {
  return $convertToMarkdownString(
    MARKDOWN_TRANSFORMERS,
    undefined,
    true
  ).trim();
}
