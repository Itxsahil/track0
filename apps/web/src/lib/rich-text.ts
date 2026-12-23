import type { AnyExtension, JSONContent } from "@tiptap/core";
import { mergeAttributes, Node } from "@tiptap/core";
import Image from "@tiptap/extension-image";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import { TableKit } from "@tiptap/extension-table";
import { Markdown, MarkdownManager } from "@tiptap/markdown";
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

const VIDEO_SOURCE = /\.(?:mp4|webm|mov)(?:[?#]|$)/iu;

/** Whether a Markdown image link points at a video (by its extension). */
export function isVideoSource(src: string): boolean {
  return VIDEO_SOURCE.test(src);
}

type ResolveSource = (src: string) => string;

/**
 * Images as Markdown ![alt](src). A link to a video file becomes a video
 * instead, since Markdown has no video syntax of its own. The stored src
 * stays as written (attachments are /api/attachments/… paths); resolve
 * only changes where the browser loads it from.
 */
function mediaImage(resolve: ResolveSource) {
  return Image.extend({
    parseMarkdown: (token, helpers) =>
      helpers.createNode(isVideoSource(token.href ?? "") ? "video" : "image", {
        src: token.href,
        title: token.title,
        alt: token.text,
      }),
    renderHTML({ HTMLAttributes }) {
      return [
        "img",
        mergeAttributes(this.options.HTMLAttributes, HTMLAttributes, {
          src: resolve(String(HTMLAttributes.src ?? "")),
          loading: "lazy",
        }),
      ];
    },
  }).configure({ inline: true });
}

/** A video player, stored in Markdown the same way as an image. */
function videoNode(resolve: ResolveSource) {
  return Node.create({
    name: "video",
    group: "inline",
    inline: true,
    atom: true,
    draggable: true,
    addAttributes: () => ({
      src: { default: null },
      alt: { default: null },
      title: { default: null },
    }),
    parseHTML: () => [{ tag: "video[src]" }],
    renderHTML: ({ HTMLAttributes }) => [
      "video",
      mergeAttributes(HTMLAttributes, {
        src: resolve(String(HTMLAttributes.src ?? "")),
        controls: "true",
        preload: "metadata",
        playsinline: "true",
      }),
    ],
    renderMarkdown: (node) =>
      `![${String(node.attrs?.alt ?? "")}](${String(node.attrs?.src ?? "")})`,
  });
}

/**
 * What the editor can hold, which is what Markdown can express: no
 * underline (Markdown has none), and links only to web and mail
 * addresses. Shared by the editor and the Markdown round-trip tests.
 */
export function richTextExtensions(
  resolve: ResolveSource = (src) => src
): AnyExtension[] {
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
    mediaImage(resolve),
    videoNode(resolve),
    Markdown,
  ];
}

const INLINE_TYPES = new Set(["text", "image", "video", "hardBreak"]);
/** Nodes holding blocks, where a stray inline node needs a paragraph. */
const BLOCK_CONTAINERS = new Set([
  "doc",
  "blockquote",
  "listItem",
  "taskItem",
  "tableCell",
  "tableHeader",
]);

/**
 * Wraps runs of inline nodes sitting directly in a block container in a
 * paragraph. An image or video alone on its line parses that way, which
 * the editor's schema would refuse.
 */
function wrapStrayInlines(node: JSONContent): JSONContent {
  const children = node.content?.map(wrapStrayInlines);
  if (!(children && BLOCK_CONTAINERS.has(node.type ?? ""))) {
    return children ? { ...node, content: children } : node;
  }
  const content: JSONContent[] = [];
  let run: JSONContent[] = [];
  const flush = () => {
    if (run.length > 0) {
      content.push({ type: "paragraph", content: run });
      run = [];
    }
  };
  for (const child of children) {
    if (INLINE_TYPES.has(child.type ?? "")) {
      run.push(child);
    } else {
      flush();
      content.push(child);
    }
  }
  flush();
  return { ...node, content };
}

let manager: MarkdownManager | undefined;

/** Stored Markdown as the editor's document. */
export function markdownToDoc(markdown: string): JSONContent {
  manager ??= new MarkdownManager({ extensions: richTextExtensions() });
  return wrapStrayInlines(manager.parse(markdown));
}
