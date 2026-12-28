import { writeFile } from "node:fs/promises";

/**
 * Refreshes src/throwaway-domains.json from the public-domain (CC0) list
 * at github.com/disposable-email-domains/disposable-email-domains.
 * Run with `bun run throwaway-domains` in packages/auth, then commit.
 */
const SOURCE =
  "https://raw.githubusercontent.com/disposable-email-domains/disposable-email-domains/main/disposable_email_blocklist.conf";

const response = await fetch(SOURCE);
if (!response.ok) {
  throw new Error(`Couldn't download the list: HTTP ${response.status}`);
}
const domains = [
  ...new Set(
    (await response.text())
      .split("\n")
      .map((line) => line.trim().toLowerCase())
      .filter((line) => line && !line.startsWith("#"))
  ),
].sort();
await writeFile(
  new URL("../src/throwaway-domains.json", import.meta.url),
  `${JSON.stringify(domains, null, 2)}\n`
);
console.info(`Saved ${domains.length} throwaway email domains`);
