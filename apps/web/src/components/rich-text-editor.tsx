"use client";

import { Placeholder } from "@tiptap/extensions";
import type { Editor } from "@tiptap/react";
import { EditorContent, useEditor, useEditorState } from "@tiptap/react";
import { Button } from "@track0/ui/components/button";
import { cn } from "@track0/ui/lib/utils";
import {
  BoldIcon,
  CodeIcon,
  Heading2Icon,
  ItalicIcon,
  LinkIcon,
  ListChecksIcon,
  ListIcon,
  ListOrderedIcon,
  SquareCodeIcon,
  StrikethroughIcon,
  TextQuoteIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { PROSE_CLASSES } from "@/components/markdown";
import { normalizeUrl, richTextExtensions } from "@/lib/rich-text";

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

function Toolbar({ editor }: { editor: Editor }) {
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
  const callbacks = useRef({ onChange, onSubmit, onCancel });
  useEffect(() => {
    callbacks.current = { onChange, onSubmit, onCancel };
  });

  const editor = useEditor({
    extensions: [
      ...richTextExtensions(),
      Placeholder.configure({ placeholder }),
    ],
    content: value,
    contentType: "markdown",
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
      {editor ? <Toolbar editor={editor} /> : <div className="h-8 border-b" />}
      <EditorContent editor={editor} />
    </div>
  );
}
