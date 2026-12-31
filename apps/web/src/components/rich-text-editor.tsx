"use client";

import FileHandler from "@tiptap/extension-file-handler";
import { Placeholder } from "@tiptap/extensions";
import type { Editor } from "@tiptap/react";
import { EditorContent, useEditor, useEditorState } from "@tiptap/react";
import { Button } from "@track0/ui/components/button";
import { cn } from "@track0/ui/lib/utils";
import {
  BoldIcon,
  CodeIcon,
  Heading2Icon,
  ImagePlusIcon,
  ItalicIcon,
  LinkIcon,
  ListChecksIcon,
  ListIcon,
  ListOrderedIcon,
  SquareCodeIcon,
  StrikethroughIcon,
  TextQuoteIcon,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";

import { PROSE_CLASSES } from "@/components/markdown";
import {
  ACCEPTED_TYPES,
  fileProblem,
  resolveMediaSource,
  uploadAttachment,
  useAttachmentLimits,
} from "@/lib/attachments";
import {
  isVideoSource,
  markdownToDoc,
  normalizeUrl,
  richTextExtensions,
} from "@/lib/rich-text";
import { useWorkspace } from "@/lib/workspace";

const MOD =
  typeof navigator !== "undefined" && /Mac/u.test(navigator.platform)
    ? "⌘"
    : "Ctrl+";

function ToolbarButton({
  label,
  pressed,
  onClick,
  children,
}: {
  label: string;
  pressed: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <Button
      aria-label={label}
      aria-pressed={pressed}
      className={cn(pressed && "bg-muted text-foreground")}
      onClick={onClick}
      // Keep the editor's selection while clicking the toolbar.
      onMouseDown={(event) => event.preventDefault()}
      size="icon-xs"
      title={label}
      type="button"
      variant="ghost"
    >
      {children}
    </Button>
  );
}

function LinkInput({ onDone }: { onDone: (url: string | null) => void }) {
  const [text, setText] = useState("");
  const [invalid, setInvalid] = useState(false);
  return (
    <input
      aria-invalid={invalid}
      aria-label="Link address"
      autoFocus
      className="border-input aria-invalid:border-destructive h-6 w-56 rounded border bg-transparent px-1.5 text-xs outline-none"
      onBlur={() => onDone(null)}
      onChange={(event) => {
        setText(event.target.value);
        setInvalid(false);
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          const url = normalizeUrl(text);
          if (url) {
            onDone(url);
          } else {
            setInvalid(true);
          }
        }
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          onDone(null);
        }
      }}
      placeholder="https://… then Enter"
      value={text}
    />
  );
}

function Toolbar({
  editor,
  onAttach,
}: {
  editor: Editor;
  onAttach?: () => void;
}) {
  const [linking, setLinking] = useState(false);
  // Re-render only when what the buttons show changes.
  const active = useEditorState({
    editor,
    selector: ({ editor: current }) => ({
      bold: current.isActive("bold"),
      italic: current.isActive("italic"),
      strike: current.isActive("strike"),
      code: current.isActive("code"),
      link: current.isActive("link"),
      heading: current.isActive("heading"),
      bulletList: current.isActive("bulletList"),
      orderedList: current.isActive("orderedList"),
      taskList: current.isActive("taskList"),
      blockquote: current.isActive("blockquote"),
      codeBlock: current.isActive("codeBlock"),
    }),
  });
  const run = () => editor.chain().focus();

  return (
    <div
      aria-label="Formatting"
      className="flex flex-wrap items-center gap-0.5 border-b px-1.5 py-1"
      role="toolbar"
    >
      <ToolbarButton
        label={`Bold (${MOD}B)`}
        onClick={() => run().toggleBold().run()}
        pressed={active.bold}
      >
        <BoldIcon />
      </ToolbarButton>
      <ToolbarButton
        label={`Italic (${MOD}I)`}
        onClick={() => run().toggleItalic().run()}
        pressed={active.italic}
      >
        <ItalicIcon />
      </ToolbarButton>
      <ToolbarButton
        label="Strikethrough"
        onClick={() => run().toggleStrike().run()}
        pressed={active.strike}
      >
        <StrikethroughIcon />
      </ToolbarButton>
      <ToolbarButton
        label="Inline code"
        onClick={() => run().toggleCode().run()}
        pressed={active.code}
      >
        <CodeIcon />
      </ToolbarButton>
      {linking ? (
        <LinkInput
          onDone={(url) => {
            setLinking(false);
            if (url) {
              run().extendMarkRange("link").setLink({ href: url }).run();
            } else {
              editor.commands.focus();
            }
          }}
        />
      ) : (
        <ToolbarButton
          label={active.link ? "Remove link" : "Link"}
          onClick={() =>
            active.link
              ? run().extendMarkRange("link").unsetLink().run()
              : setLinking(true)
          }
          pressed={active.link}
        >
          <LinkIcon />
        </ToolbarButton>
      )}
      <span aria-hidden className="bg-border mx-1 h-4 w-px" />
      <ToolbarButton
        label="Heading"
        onClick={() => run().toggleHeading({ level: 2 }).run()}
        pressed={active.heading}
      >
        <Heading2Icon />
      </ToolbarButton>
      <ToolbarButton
        label="Bulleted list"
        onClick={() => run().toggleBulletList().run()}
        pressed={active.bulletList}
      >
        <ListIcon />
      </ToolbarButton>
      <ToolbarButton
        label="Numbered list"
        onClick={() => run().toggleOrderedList().run()}
        pressed={active.orderedList}
      >
        <ListOrderedIcon />
      </ToolbarButton>
      <ToolbarButton
        label="Checklist"
        onClick={() => run().toggleTaskList().run()}
        pressed={active.taskList}
      >
        <ListChecksIcon />
      </ToolbarButton>
      <ToolbarButton
        label="Quote"
        onClick={() => run().toggleBlockquote().run()}
        pressed={active.blockquote}
      >
        <TextQuoteIcon />
      </ToolbarButton>
      <ToolbarButton
        label="Code block"
        onClick={() => run().toggleCodeBlock().run()}
        pressed={active.codeBlock}
      >
        <SquareCodeIcon />
      </ToolbarButton>
      {onAttach ? (
        <>
          <span aria-hidden className="bg-border mx-1 h-4 w-px" />
          <ToolbarButton
            label="Attach an image or video (or paste, or drop it here)"
            onClick={onAttach}
            pressed={false}
          >
            <ImagePlusIcon />
          </ToolbarButton>
        </>
      ) : null}
    </div>
  );
}

interface Upload {
  id: string;
  name: string;
  progress: number;
}

/**
 * Uploads pasted, dropped or picked files to storage and puts each one in
 * the editor as an image or video once it's ready.
 */
function useUploads() {
  const { workspace } = useWorkspace();
  const limits = useAttachmentLimits();
  const [uploads, setUploads] = useState<Upload[]>([]);
  const enabled = limits.data?.enabled === true;

  const upload = useCallback(
    async (editor: Editor, files: File[], position?: number) => {
      if (!limits.data?.enabled) {
        toast.error("Attachments aren't set up on this server.");
        return;
      }
      const allowed = limits.data;
      // One at a time, so files land in the order they were picked.
      await files.reduce(async (previous, file) => {
        await previous;
        const problem = fileProblem(file, allowed);
        if (problem) {
          toast.error(problem);
          return;
        }
        const id = crypto.randomUUID();
        setUploads((list) => [...list, { id, name: file.name, progress: 0 }]);
        try {
          const done = await uploadAttachment(workspace.id, file, (progress) =>
            setUploads((list) =>
              list.map((entry) =>
                entry.id === id ? { ...entry, progress } : entry
              )
            )
          );
          const node = {
            type: isVideoSource(done.path) ? "video" : "image",
            attrs: { src: done.path, alt: done.filename },
          };
          const chain = editor.chain().focus();
          (position === undefined
            ? chain.insertContent(node)
            : chain.insertContentAt(position, node)
          ).run();
        } catch (error) {
          toast.error(
            error instanceof Error ? error.message : "The upload failed."
          );
        } finally {
          setUploads((list) => list.filter((entry) => entry.id !== id));
        }
      }, Promise.resolve());
    },
    [limits.data, workspace.id]
  );

  return { enabled, upload, uploads };
}

function UploadProgress({ uploads }: { uploads: Upload[] }) {
  if (uploads.length === 0) {
    return null;
  }
  return (
    <div
      aria-live="polite"
      className="grid grid-cols-1 gap-1 border-t px-2.5 py-1.5 text-xs"
    >
      {uploads.map((entry) => (
        <div className="flex items-center gap-2" key={entry.id}>
          <span
            className="text-muted-foreground min-w-0 flex-1 truncate"
            title={entry.name}
          >
            Uploading {entry.name}…
          </span>
          <span className="bg-muted h-1 w-24 shrink-0 overflow-hidden rounded-full">
            <span
              className="bg-primary block h-full rounded-full transition-[width]"
              style={{ width: `${Math.round(entry.progress * 100)}%` }}
            />
          </span>
          <span className="w-8 shrink-0 text-right tabular-nums">
            {Math.round(entry.progress * 100)}%
          </span>
        </div>
      ))}
    </div>
  );
}

/**
 * A WYSIWYG editor (Tiptap) for issue descriptions and comments. It
 * reads and writes Markdown, the format track0 stores and its API, MCP
 * tools, emails and webhooks use, so nothing outside the editor
 * changes. Markdown typed into it (**bold**, "- " for a list, "[ ] "
 * for a checklist, "```" for code) turns into formatting as you type.
 * onChange fires only when someone edits, so opening and saving
 * unchanged text doesn't rewrite it. To clear it, give it a new key.
 */
export function RichTextEditor({
  value,
  onChange,
  placeholder,
  ariaLabel,
  autoFocus = false,
  onSubmit,
  onCancel,
  className,
  contentClassName,
}: {
  value: string;
  onChange: (markdown: string) => void;
  placeholder: string;
  ariaLabel: string;
  autoFocus?: boolean;
  onSubmit?: () => void;
  onCancel?: () => void;
  className?: string;
  contentClassName?: string;
}) {
  // The editor is created once; read the latest callbacks through a ref.
  const { enabled: canAttach, upload, uploads } = useUploads();
  const callbacks = useRef({ onChange, onSubmit, onCancel, upload });
  useEffect(() => {
    callbacks.current = { onChange, onSubmit, onCancel, upload };
  });
  const fileInput = useRef<HTMLInputElement>(null);

  const editor = useEditor({
    extensions: [
      ...richTextExtensions(resolveMediaSource),
      Placeholder.configure({ placeholder }),
      FileHandler.configure({
        allowedMimeTypes: ACCEPTED_TYPES,
        onPaste: (current, files) => {
          callbacks.current.upload(current, files);
        },
        onDrop: (current, files, position) => {
          callbacks.current.upload(current, files, position);
        },
      }),
    ],
    content: markdownToDoc(value),
    autofocus: autoFocus ? "end" : false,
    // The page renders on the server first; build the editor in the browser.
    immediatelyRender: false,
    editorProps: {
      attributes: {
        "aria-label": ariaLabel,
        "aria-multiline": "true",
        class: cn(
          PROSE_CLASSES,
          "min-h-20 px-2.5 py-2 outline-none",
          contentClassName
        ),
        role: "textbox",
      },
      // On a touch screen ProseMirror handles a tap itself, and its gap
      // cursor claims taps on an empty editor, which stops the browser from
      // focusing it: the first tap did nothing and the keyboard stayed shut.
      // Focus first, then let the click go on as usual.
      handleClick: (view) => {
        if (!view.hasFocus()) {
          view.focus();
        }
        return false;
      },
      handleKeyDown: (_view, event) => {
        const { onSubmit: submit, onCancel: cancel } = callbacks.current;
        if (
          event.key === "Enter" &&
          (event.metaKey || event.ctrlKey) &&
          submit
        ) {
          event.preventDefault();
          submit();
          return true;
        }
        if (event.key === "Escape" && cancel) {
          event.preventDefault();
          cancel();
          return true;
        }
        return false;
      },
    },
    onUpdate: ({ editor: current }) =>
      callbacks.current.onChange(current.getMarkdown().trim()),
  });

  return (
    <div
      className={cn(
        "border-input focus-within:border-ring focus-within:ring-ring/50 dark:bg-input/30 rounded-md border bg-transparent shadow-xs transition-[color,box-shadow] focus-within:ring-3",
        className
      )}
    >
      {editor ? (
        <Toolbar
          editor={editor}
          onAttach={canAttach ? () => fileInput.current?.click() : undefined}
        />
      ) : (
        <div className="h-8 border-b" />
      )}
      <EditorContent editor={editor} />
      <UploadProgress uploads={uploads} />
      {canAttach ? (
        <input
          accept={ACCEPTED_TYPES.join(",")}
          aria-hidden
          className="hidden"
          multiple
          onChange={(event) => {
            const files = [...(event.target.files ?? [])];
            event.target.value = "";
            if (editor && files.length > 0) {
              upload(editor, files);
            }
          }}
          ref={fileInput}
          tabIndex={-1}
          type="file"
        />
      ) : null}
    </div>
  );
}
