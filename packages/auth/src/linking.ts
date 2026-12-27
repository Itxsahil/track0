import type { GenericEndpointContext } from "@better-auth/core";

const SOCIAL_PROVIDERS = new Set(["github", "google"]);

/**
 * Hands an account over to the person who proved they own its email.
 *
 * Anyone can sign up with a password under an address they only typed in.
 * When Google or GitHub then confirms who owns that address, they get the
 * account, and what an earlier stranger could still use to get in goes:
 * the password and every session. Without this, someone could register
 * your address first and keep reading your account after you join it.
 *
 * A database hook on new accounts, before the provider's is saved. The
 * user's email becomes verified right after, so it happens only once, and
 * an after-hook would run too late: it would end the new session too.
 */
export function dropUnprovenAccess() {
  return async (
    adding: { providerId: string; userId: string },
    ctx: GenericEndpointContext | null
  ) => {
    if (!(ctx && SOCIAL_PROVIDERS.has(adding.providerId))) {
      return;
    }
    const { internalAdapter } = ctx.context;
    const owner = await internalAdapter.findUserById(adding.userId);
    if (!owner || owner.emailVerified) {
      return;
    }
    const accounts = await internalAdapter.findAccounts(adding.userId);
    const passwords = accounts.filter(
      (existing) => existing.providerId === "credential"
    );
    if (passwords.length === 0) {
      return;
    }
    await Promise.all(
      passwords.map((existing) => internalAdapter.deleteAccount(existing.id))
    );
    await internalAdapter.deleteUserSessions(adding.userId);
  };
}
