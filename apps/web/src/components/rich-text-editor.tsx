"use client";

import { $createCodeNode, $isCodeNode } from "@lexical/code";
import { $isLinkNode, TOGGLE_LINK_COMMAND } from "@lexical/link";
import {
  INSERT_CHECK_LIST_COMMAND,
  INSERT_ORDERED_LIST_COMMAND,
  INSERT_UNORDERED_LIST_COMMAND,
  ListNode,
  REMOVE_LIST_COMMAND,
} from "@lexical/list";
import { AutoLinkPlugin } from "@lexical/react/LexicalAutoLinkPlugin";
import { CheckListPlugin } from "@lexical/react/LexicalCheckListPlugin";
import type { InitialConfigType } from "@lexical/react/LexicalComposer";
import { LexicalComposer } from "@lexical/react/LexicalComposer";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import { ContentEditable } from "@lexical/react/LexicalContentEditable";
import { LexicalErrorBoundary } from "@lexical/react/LexicalErrorBoundary";
import { HistoryPlugin } from "@lexical/react/LexicalHistoryPlugin";
import { LinkPlugin } from "@lexical/react/LexicalLinkPlugin";
import { ListPlugin } from "@lexical/react/LexicalListPlugin";
import { MarkdownShortcutPlugin } from "@lexical/react/LexicalMarkdownShortcutPlugin";
import { OnChangePlugin } from "@lexical/react/LexicalOnChangePlugin";
import { RichTextPlugin } from "@lexical/react/LexicalRichTextPlugin";
import {
  $createHeadingNode,
  $createQuoteNode,
  $isHeadingNode,
  $isQuoteNode,
} from "@lexical/rich-text";
import { $setBlocksType } from "@lexical/selection";
import { $getNearestNodeOfType, mergeRegister } from "@lexical/utils";
import { Button } from "@track0/ui/components/button";
import { cn } from "@track0/ui/lib/utils";
import type { LexicalEditor, TextFormatType } from "lexical";
import {
  $createParagraphNode,
  $getSelection,
  $isRangeSelection,
  COMMAND_PRIORITY_HIGH,
  COMMAND_PRIORITY_LOW,
  FORMAT_TEXT_COMMAND,
  KEY_ENTER_COMMAND,
  KEY_ESCAPE_COMMAND,
  SELECTION_CHANGE_COMMAND,
} from "lexical";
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
import { useCallback, useEffect, useRef, useState } from "react";

import { PROSE_CLASSES } from "@/components/markdown";
import {
  $exportMarkdown,
  $importMarkdown,
  MARKDOWN_TRANSFORMERS,
  RICH_TEXT_NODES,
} from "@/lib/rich-text";

/**
 * Class names Lexical puts on what it renders. Most block styling comes
 * from PROSE_CLASSES on the editable area, as in rendered Markdown.
 */
const THEME: InitialConfigType["theme"] = {
  code: "block whitespace-pre font-mono text-xs bg-muted rounded-md p-3 overflow-x-auto",
  link: "text-primary underline",
  list: {
    checklist: "!list-none !pl-0",
    listitemChecked: "rt-check rt-check-on",
    listitemUnchecked: "rt-check",
    nested: { listitem: "list-none" },
  },
  text: {
    bold: "font-semibold",
    code: "bg-muted rounded px-1 font-mono text-[0.85em]",
    italic: "italic",
    strikethrough: "line-through",
  },
};

const URL_PATTERN = /^(?:https?:\/\/|mailto:)/iu;
const BARE_DOMAIN = /^[\w-]+(?:\.[\w-]+)+(?:\/\S*)?$/u;

/** A link someone typed, made absolute; null if it isn't a web or mail link. */
function normalizeUrl(text: string): string | null {
  const url = text.trim();
  if (URL_PATTERN.test(url)) {
    return url;
  }
  return BARE_DOMAIN.test(url) ? `https://${url}` : null;
}

const AUTO_LINK = /\bhttps?:\/\/[^\s<>()]+[^\s<>().,;:!?'"]/u;
const AUTO_LINK_MATCHERS = [
  (text: string) => {
    const match = AUTO_LINK.exec(text);
    return match
      ? {
          index: match.index,
          length: match[0].length,
          text: match[0],
          url: match[0],
        }
      : null;
  },
];

type BlockType =
  "paragraph" | "h2" | "quote" | "code" | "bullet" | "number" | "check";

interface ToolbarState {
  block: BlockType;
  formats: Set<TextFormatType>;
  link: boolean;
}

const EMPTY_TOOLBAR: ToolbarState = {
  block: "paragraph",
  formats: new Set(),
  link: false,
};

const LIST_BLOCKS: Record<string, BlockType> = {
  bullet: "bullet",
  number: "number",
  check: "check",
};

/** What the selection is in, for the toolbar's pressed buttons. */
function $readToolbarState(): ToolbarState {
  const selection = $getSelection();
  if (!$isRangeSelection(selection)) {
    return EMPTY_TOOLBAR;
  }
  const anchor = selection.anchor.getNode();
  const top =
    anchor.getKey() === "root" ? anchor : anchor.getTopLevelElementOrThrow();
  let block: BlockType = "paragraph";
  const list = $getNearestNodeOfType(anchor, ListNode);
  if (list) {
    block = LIST_BLOCKS[list.getListType()] ?? "bullet";
  } else if ($isHeadingNode(top)) {
    block = "h2";
  } else if ($isQuoteNode(top)) {
    block = "quote";
  } else if ($isCodeNode(top)) {
    block = "code";
  }
  const formats = new Set<TextFormatType>(
    (["bold", "italic", "strikethrough", "code"] as const).filter((format) =>
      selection.hasFormat(format)
    )
  );
  const parent = anchor.getParent();
  return {
    block,
    formats,
    link: $isLinkNode(parent) || $isLinkNode(anchor),
  };
}

/** Turns the selected blocks into a block type, or back to paragraphs. */
function setBlock(editor: LexicalEditor, current: BlockType, next: BlockType) {
  const target = current === next ? "paragraph" : next;
  if (
    (current === "bullet" || current === "number" || current === "check") &&
    (target === "paragraph" || target === current)
  ) {
    editor.dispatchCommand(REMOVE_LIST_COMMAND, undefined);
    return;
  }
  if (target === "bullet") {
    editor.dispatchCommand(INSERT_UNORDERED_LIST_COMMAND, undefined);
    return;
  }
  if (target === "number") {
    editor.dispatchCommand(INSERT_ORDERED_LIST_COMMAND, undefined);
    return;
  }
  if (target === "check") {
    editor.dispatchCommand(INSERT_CHECK_LIST_COMMAND, undefined);
    return;
  }
  editor.update(() => {
    const selection = $getSelection();
    if (!$isRangeSelection(selection)) {
      return;
    }
    if (target === "h2") {
      $setBlocksType(selection, () => $createHeadingNode("h2"));
    } else if (target === "quote") {
      $setBlocksType(selection, () => $createQuoteNode());
    } else if (target === "code") {
      $setBlocksType(selection, () => $createCodeNode());
    } else {
      $setBlocksType(selection, () => $createParagraphNode());
    }
  });
}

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

const MOD =
  typeof navigator !== "undefined" && /Mac/u.test(navigator.platform)
    ? "⌘"
    : "Ctrl+";

function Toolbar() {
  const [editor] = useLexicalComposerContext();
  const [state, setState] = useState<ToolbarState>(EMPTY_TOOLBAR);
  const [linking, setLinking] = useState(false);

  useEffect(() => {
    const refresh = () =>
      editor.getEditorState().read(() => setState($readToolbarState()));
    return mergeRegister(
      editor.registerUpdateListener(refresh),
      editor.registerCommand(
        SELECTION_CHANGE_COMMAND,
        () => {
          refresh();
          return false;
        },
        COMMAND_PRIORITY_LOW
      )
    );
  }, [editor]);

  const format = (type: TextFormatType) =>
    editor.dispatchCommand(FORMAT_TEXT_COMMAND, type);
  const block = (next: BlockType) => setBlock(editor, state.block, next);

  return (
    <div
      aria-label="Formatting"
      className="flex flex-wrap items-center gap-0.5 border-b px-1.5 py-1"
      role="toolbar"
    >
      <ToolbarButton
        label={`Bold (${MOD}B)`}
        onClick={() => format("bold")}
        pressed={state.formats.has("bold")}
      >
        <BoldIcon />
      </ToolbarButton>
      <ToolbarButton
        label={`Italic (${MOD}I)`}
        onClick={() => format("italic")}
        pressed={state.formats.has("italic")}
      >
        <ItalicIcon />
      </ToolbarButton>
      <ToolbarButton
        label="Strikethrough"
        onClick={() => format("strikethrough")}
        pressed={state.formats.has("strikethrough")}
      >
        <StrikethroughIcon />
      </ToolbarButton>
      <ToolbarButton
        label="Inline code"
        onClick={() => format("code")}
        pressed={state.formats.has("code")}
      >
        <CodeIcon />
      </ToolbarButton>
      {linking ? (
        <LinkInput
          onDone={(url) => {
            setLinking(false);
            if (url) {
              editor.dispatchCommand(TOGGLE_LINK_COMMAND, {
                url,
                rel: "noopener noreferrer nofollow",
                target: "_blank",
              });
            }
            editor.focus();
          }}
        />
      ) : (
        <ToolbarButton
          label={state.link ? "Remove link" : "Link"}
          onClick={() =>
            state.link
              ? editor.dispatchCommand(TOGGLE_LINK_COMMAND, null)
              : setLinking(true)
          }
          pressed={state.link}
        >
          <LinkIcon />
        </ToolbarButton>
      )}
      <span aria-hidden className="bg-border mx-1 h-4 w-px" />
      <ToolbarButton
        label="Heading"
        onClick={() => block("h2")}
        pressed={state.block === "h2"}
      >
        <Heading2Icon />
      </ToolbarButton>
      <ToolbarButton
        label="Bulleted list"
        onClick={() => block("bullet")}
        pressed={state.block === "bullet"}
      >
        <ListIcon />
      </ToolbarButton>
      <ToolbarButton
        label="Numbered list"
        onClick={() => block("number")}
        pressed={state.block === "number"}
      >
        <ListOrderedIcon />
      </ToolbarButton>
      <ToolbarButton
        label="Checklist"
        onClick={() => block("check")}
        pressed={state.block === "check"}
      >
        <ListChecksIcon />
      </ToolbarButton>
      <ToolbarButton
        label="Quote"
        onClick={() => block("quote")}
        pressed={state.block === "quote"}
      >
        <TextQuoteIcon />
      </ToolbarButton>
      <ToolbarButton
        label="Code block"
        onClick={() => block("code")}
        pressed={state.block === "code"}
      >
        <SquareCodeIcon />
      </ToolbarButton>
    </div>
  );
}

/** ⌘/Ctrl + Enter submits; Escape cancels when the caller handles it. */
function KeysPlugin({
  onSubmit,
  onCancel,
}: {
  onSubmit?: () => void;
  onCancel?: () => void;
}) {
  const [editor] = useLexicalComposerContext();
  // Read the latest callbacks without re-registering on every render.
  const callbacks = useRef({ onSubmit, onCancel });
  callbacks.current = { onSubmit, onCancel };
  useEffect(
    () =>
      mergeRegister(
        editor.registerCommand(
          KEY_ENTER_COMMAND,
          (event) => {
            if (
              event &&
              (event.metaKey || event.ctrlKey) &&
              callbacks.current.onSubmit
            ) {
              event.preventDefault();
              callbacks.current.onSubmit();
              return true;
            }
            return false;
          },
          COMMAND_PRIORITY_HIGH
        ),
        editor.registerCommand(
          KEY_ESCAPE_COMMAND,
          (event) => {
            if (!callbacks.current.onCancel) {
              return false;
            }
            event.preventDefault();
            callbacks.current.onCancel();
            return true;
          },
          COMMAND_PRIORITY_HIGH
        )
      ),
    [editor]
  );
  return null;
}

function AutoFocus() {
  const [editor] = useLexicalComposerContext();
  useEffect(() => {
    // Put the caret at the end, where someone editing usually continues.
    editor.focus(undefined, { defaultSelection: "rootEnd" });
  }, [editor]);
  return null;
}

/**
 * A WYSIWYG editor for issue descriptions and comments. It reads and
 * writes Markdown, the format track0 stores and its API, MCP tools,
 * emails and webhooks use, so nothing outside the editor changes.
 * Markdown typed into it (**bold**, "- " for a list, "```" for code)
 * turns into formatting as you type. onChange fires only when someone
 * edits, so opening and saving unchanged text doesn't rewrite it.
 * To clear it, give it a new key.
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
  // The editor is seeded once; later changes to value don't reset it.
  const [initialConfig] = useState<InitialConfigType>(() => ({
    namespace: "track0",
    nodes: RICH_TEXT_NODES,
    theme: THEME,
    editorState: () => $importMarkdown(value),
    onError: (error) => {
      throw error;
    },
  }));
  const handleChange = useCallback(
    (_state: unknown, editor: LexicalEditor) =>
      editor.getEditorState().read(() => onChange($exportMarkdown())),
    [onChange]
  );

  return (
    <LexicalComposer initialConfig={initialConfig}>
      <div
        className={cn(
          "border-input focus-within:border-ring focus-within:ring-ring/50 dark:bg-input/30 rounded-md border bg-transparent shadow-xs transition-[color,box-shadow] focus-within:ring-3",
          className
        )}
      >
        <Toolbar />
        <div className="relative">
          <RichTextPlugin
            contentEditable={
              <ContentEditable
                aria-label={ariaLabel}
                aria-placeholder={placeholder}
                className={cn(
                  PROSE_CLASSES,
                  "min-h-20 px-2.5 py-2 outline-none",
                  contentClassName
                )}
                placeholder={
                  <div className="text-muted-foreground pointer-events-none absolute top-2 left-2.5 text-sm select-none">
                    {placeholder}
                  </div>
                }
              />
            }
            ErrorBoundary={LexicalErrorBoundary}
          />
        </div>
      </div>
      <HistoryPlugin />
      <ListPlugin />
      <CheckListPlugin />
      <LinkPlugin validateUrl={(url) => normalizeUrl(url) === url} />
      <AutoLinkPlugin matchers={AUTO_LINK_MATCHERS} />
      <MarkdownShortcutPlugin transformers={MARKDOWN_TRANSFORMERS} />
      <OnChangePlugin ignoreSelectionChange onChange={handleChange} />
      <KeysPlugin onCancel={onCancel} onSubmit={onSubmit} />
      {autoFocus ? <AutoFocus /> : null}
    </LexicalComposer>
  );
}
