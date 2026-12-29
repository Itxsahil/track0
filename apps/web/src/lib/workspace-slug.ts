/*
 * Workspace URLs ("acme" in track0.app/acme). Names can repeat; URLs
 * can't, so the onboarding page checks each one as it's typed.
 */

const NON_SLUG_CHARACTERS = /[^a-z0-9]+/gu;
const EDGE_DASHES = /^-+|-+$/gu;
const LEADING_DASHES = /^-+/u;
const MAX_LENGTH = 40;

/** A URL made from a workspace name: "Acme Design" → "acme-design". */
export function toSlug(name: string) {
  return name
    .toLowerCase()
    .replace(NON_SLUG_CHARACTERS, "-")
    .replace(EDGE_DASHES, "")
    .slice(0, MAX_LENGTH);
}

/**
 * The URL field as it's typed: like toSlug, but a dash at the end stays,
 * so "acme-2" can be typed one key at a time.
 */
export function typedSlug(value: string) {
  return value
    .toLowerCase()
    .replace(NON_SLUG_CHARACTERS, "-")
    .replace(LEADING_DASHES, "")
    .slice(0, MAX_LENGTH);
}

/** The URL the typed field stands for, without a dash at either end. */
export function finalSlug(typed: string) {
  return typed.replace(EDGE_DASHES, "");
}
