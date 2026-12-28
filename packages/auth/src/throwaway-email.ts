import type { GenericEndpointContext } from "@better-auth/core";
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

type Adapter = GenericEndpointContext["context"]["adapter"];

/**
 * True when a workspace has a pending invitation for this email. Its
 * owners or admins vouched for the address, so it may join whatever it is.
 */
async function isInvited(adapter: Adapter, email: string) {
  const invitations = await adapter.findMany<{ expiresAt: Date | string }>({
    model: "invitation",
    where: [
      { field: "email", value: email.trim().toLowerCase() },
      { field: "status", value: "pending" },
    ],
  });
  const now = Date.now();
  return invitations.some((row) => new Date(row.expiresAt).getTime() > now);
}

/**
 * Refuses to make an account for a throwaway address, however someone
 * signs up (an email code, Google, GitHub or SSO), unless a workspace
 * invited it. Accounts that already exist aren't affected.
 */
export async function refuseThrowawaySignUp(adapter: Adapter, email: string) {
  if (isThrowawayEmail(email) && !(await isInvited(adapter, email))) {
    throw new APIError("FORBIDDEN", {
      code: "THROWAWAY_EMAIL",
      message: THROWAWAY_EMAIL_MESSAGE,
    });
  }
}
