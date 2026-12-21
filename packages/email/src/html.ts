const ENTITIES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

/** Makes text safe to put inside HTML, such as an issue title. */
export function escapeHtml(value: string): string {
  return value.replaceAll(/[&<>"']/gu, (char) => ENTITIES[char] ?? char);
}
