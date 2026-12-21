/**
 * Converts Jira's Atlassian Document Format (the JSON its API returns for
 * descriptions and comments) to Markdown. Covers the common nodes; anything
 * else keeps its text.
 */

interface AdfMark {
  attrs?: { href?: unknown };
  type: string;
}

interface AdfNode {
  attrs?: Record<string, unknown>;
  content?: AdfNode[];
  marks?: AdfMark[];
  text?: string;
  type: string;
}

const LEADING_AT = /^@/u;

function isAdfNode(value: unknown): value is AdfNode {
  return (
    typeof value === "object" &&
    value !== null &&
    "type" in value &&
    typeof value.type === "string"
  );
}

function children(node: AdfNode): AdfNode[] {
  return (node.content ?? []).filter(isAdfNode);
}

function applyMarks(text: string, marks: AdfMark[] = []): string {
  let result = text;
  for (const mark of marks) {
    switch (mark.type) {
      case "strong":
        result = `**${result}**`;
        break;
      case "em":
        result = `*${result}*`;
        break;
      case "code":
        result = `\`${result}\``;
        break;
      case "strike":
        result = `~~${result}~~`;
        break;
      case "link":
        if (typeof mark.attrs?.href === "string") {
          result = `[${result}](${mark.attrs.href})`;
        }
        break;
      default:
        break;
    }
  }
  return result;
}

function inline(nodes: AdfNode[]): string {
  return nodes
    .map((node) => {
      switch (node.type) {
        case "text":
          return applyMarks(node.text ?? "", node.marks);
        case "hardBreak":
          return "  \n";
        case "mention":
          return `@${String(node.attrs?.text ?? "someone").replace(LEADING_AT, "")}`;
        case "emoji":
          return String(node.attrs?.text ?? node.attrs?.shortName ?? "");
        case "inlineCard":
          return String(node.attrs?.url ?? "");
        default:
          return inline(children(node));
      }
    })
    .join("");
}

function list(node: AdfNode, ordered: boolean, depth: number): string {
  return children(node)
    .map((item, index) => {
      const marker = ordered ? `${index + 1}.` : "-";
      const indent = "  ".repeat(depth);
      const [first, ...rest] = children(item);
      const head = first ? block(first, depth + 1).trimStart() : "";
      const tail = rest.map((child) => block(child, depth + 1)).join("\n");
      return `${indent}${marker} ${head}${tail ? `\n${tail}` : ""}`;
    })
    .join("\n");
}

function block(node: AdfNode, depth = 0): string {
  switch (node.type) {
    case "paragraph":
      return inline(children(node));
    case "heading": {
      const level = Math.min(Math.max(Number(node.attrs?.level) || 1, 1), 6);
      return `${"#".repeat(level)} ${inline(children(node))}`;
    }
    case "bulletList":
      return list(node, false, depth);
    case "orderedList":
      return list(node, true, depth);
    case "codeBlock": {
      const language =
        typeof node.attrs?.language === "string" ? node.attrs.language : "";
      const code = children(node)
        .map((child) => child.text ?? "")
        .join("");
      return `\`\`\`${language}\n${code}\n\`\`\``;
    }
    case "blockquote":
      return children(node)
        .map((child) => block(child, depth))
        .join("\n\n")
        .split("\n")
        .map((line) => `> ${line}`)
        .join("\n");
    case "rule":
      return "---";
    case "panel":
    case "expand":
    case "nestedExpand":
      return children(node)
        .map((child) => block(child, depth))
        .join("\n\n");
    default:
      return inline(children(node)) || (node.text ?? "");
  }
}

/** Markdown for an ADF document; plain strings pass through unchanged. */
export function adfToMarkdown(value: unknown): string | null {
  if (typeof value === "string") {
    return value;
  }
  if (!isAdfNode(value)) {
    return null;
  }
  const text = children(value)
    .map((node) => block(node))
    .filter((part) => part.length > 0)
    .join("\n\n")
    .trim();
  return text.length > 0 ? text : null;
}
