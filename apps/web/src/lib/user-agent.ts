const BROWSERS: [RegExp, string][] = [
  [/Edg\//u, "Edge"],
  [/OPR\/|Opera/u, "Opera"],
  [/Firefox\//u, "Firefox"],
  [/CriOS\/|Chrome\//u, "Chrome"],
  [/Safari\//u, "Safari"],
];

const SYSTEMS: [RegExp, string][] = [
  [/iPhone/u, "iPhone"],
  [/iPad/u, "iPad"],
  [/Android/u, "Android"],
  [/CrOS/u, "ChromeOS"],
  [/Mac OS X|Macintosh/u, "macOS"],
  [/Windows/u, "Windows"],
  [/Linux/u, "Linux"],
];

const nameOf = (list: [RegExp, string][], userAgent: string) =>
  list.find(([pattern]) => pattern.test(userAgent))?.[1];

/**
 * A short name for the device behind a browser's user agent, such as
 * "Chrome on macOS", for lists of sessions and passkeys.
 */
export function describeDevice(userAgent: string | null | undefined): string {
  if (!userAgent) {
    return "Unknown device";
  }
  const browser = nameOf(BROWSERS, userAgent);
  const system = nameOf(SYSTEMS, userAgent);
  if (browser && system) {
    return `${browser} on ${system}`;
  }
  return browser ?? system ?? "Unknown device";
}
