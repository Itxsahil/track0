import type { AnyExtension } from "@tiptap/core";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import { TableKit } from "@tiptap/extension-table";
import { Markdown } from "@tiptap/markdown";
import StarterKit from "@tiptap/starter-kit";

const URL_PATTERN = /^(?:https?:\/\/|mailto:)/iu;
const BARE_DOMAIN = /^[\w-]+(?:\.[\w-]+)+(?:\/\S*)?$/u;

/** A link someone typed, made absolute; null if it isn't a web or mail link. */
export function normalizeUrl(text: string): string | null {
  const url = text.trim();
  if (URL_PATTERN.test(url)) {
    return url;
  }
  return BARE_DOMAIN.test(url) ? `https://${url}` : null;
}

/**
 * What the editor can hold, which is what Markdown can express: no
 * underline (Markdown has none), and links only to web and mail
 * addresses. Shared by the editor and the Markdown round-trip tests.
 */
export function richTextExtensions(): AnyExtension[] {
  return [
    StarterKit.configure({
      underline: false,
      link: {
        autolink: true,
        defaultProtocol: "https",
        isAllowedUri: (url) => normalizeUrl(url) === url,
        openOnClick: false,
        HTMLAttributes: {
          rel: "noopener noreferrer nofollow",
          target: "_blank",
        },
      },
    }),
    // Tables can't be made from the toolbar, but ones written in
    // Markdown survive editing.
    TableKit,
    TaskList,
    TaskItem.configure({ nested: true }),
    Markdown,
  ];
}
