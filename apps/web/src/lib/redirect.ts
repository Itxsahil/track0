/**
 * Returns `next` only if it's a path on this site. "//evil.example" and
 * "/\\evil.example" are read by browsers as other hosts, so they're refused
 * too; otherwise ?next= would be an open redirect for phishing links.
 */
export function safeNextPath(next: string | null | undefined): string {
  if (
    !next?.startsWith("/") ||
    next.startsWith("//") ||
    next.startsWith("/\\")
  ) {
    return "/";
  }
  return next;
}
