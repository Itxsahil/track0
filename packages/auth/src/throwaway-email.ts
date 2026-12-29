import { APIError } from "better-auth/api";

// Throwaway (disposable) email domains, from the public-domain list at
// github.com/disposable-email-domains/disposable-email-domains. Refresh it
// with `bun run throwaway-domains` in packages/auth.
import domains from "./throwaway-domains.json";

const THROWAWAY = new Set<string>(domains);

export const THROWAWAY_EMAIL_MESSAGE =
  "Throwaway email addresses can't be used for track0. Use your work or personal email.";

/**
 * True for an address at a throwaway email service, such as Mailinator,
 * or at a subdomain of one.
 */
export function isThrowawayEmail(email: string): boolean {
  const domain = email.trim().toLowerCase().split("@").at(-1) ?? "";
  const labels = domain.split(".");
  for (let start = 0; start < labels.length - 1; start += 1) {
    if (THROWAWAY.has(labels.slice(start).join("."))) {
      return true;
    }
  }
  return false;
}

/**
 * Refuses to make an account for a throwaway address, however someone
 * signs up (an email code, Google, GitHub or SSO). Not even an invitation
 * lets one in: workspaces can't invite such addresses (see
 * refuseThrowawayInvitation), and older invitations to them don't count.
 * Accounts that already exist aren't affected.
 */
export function refuseThrowawaySignUp(email: string) {
  if (isThrowawayEmail(email)) {
    throw new APIError("FORBIDDEN", {
      code: "THROWAWAY_EMAIL",
      message: THROWAWAY_EMAIL_MESSAGE,
    });
  }
}

/**
 * Refuses to invite a throwaway address to a workspace, so an invitation
 * can't become a way around the sign-up check.
 */
export function refuseThrowawayInvitation(email: string) {
  if (isThrowawayEmail(email)) {
    throw new APIError("BAD_REQUEST", {
      code: "THROWAWAY_EMAIL",
      message:
        "Throwaway email addresses can't be invited. Ask for their work or personal email.",
    });
  }
}
