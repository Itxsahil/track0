import type { Mailer } from "@track0/email";
import { signInCodeEmail } from "@track0/email";
import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { emailOTP } from "better-auth/plugins/email-otp";

import type { SignInMethods } from "./methods";

const CODE_TTL_SECONDS = 60 * 10;
const SEND_PATH = "/email-otp/send-verification-otp";

/** The name a new account starts with: "ada" for ada@example.com. */
export function nameFromEmail(email: string) {
  return email.split("@")[0] || email;
}

/**
 * Signing in with a code sent by email. A new email gets an account, and
 * one that already has an account signs in to it, so there's no separate
 * sign-up and no password. Typing the code proves the person owns the
 * address; Better Auth then drops any password and sessions from before
 * that was proven, as dropUnprovenAccess does for Google and GitHub.
 */
export function emailCode(mailer: Mailer, development: boolean) {
  return emailOTP({
    expiresIn: CODE_TTL_SECONDS,
    storeOTP: "hashed",
    sendVerificationOTP: async ({ email, otp }) => {
      if (development) {
        // Test accounts often have addresses that can't get email.
        console.info(`[sign-in] code for ${email}: ${otp}`);
      }
      if (mailer.enabled) {
        await mailer.send(signInCodeEmail({ to: email, code: otp }));
      }
    },
  });
}

/**
 * Refuses the email code routes track0 doesn't use, such as resetting a
 * password or changing an email, and all of them when the method is off.
 */
export function emailCodeGuard(methods: SignInMethods): BetterAuthPlugin {
  const refuse = createAuthMiddleware(() => {
    throw new APIError("NOT_FOUND", {
      message: "Signing in with an email code isn't available here",
    });
  });
  const onlySignIn = createAuthMiddleware((ctx) => {
    if (ctx.body?.type !== "sign-in") {
      throw new APIError("BAD_REQUEST", {
        message: "Codes are only for signing in",
      });
    }
    return Promise.resolve();
  });
  const isCodePath = (path: string) =>
    path === "/sign-in/email-otp" ||
    path === "/forget-password/email-otp" ||
    path.startsWith("/email-otp/");
  const isAllowed = (path: string) =>
    methods.emailCode && (path === "/sign-in/email-otp" || path === SEND_PATH);
  return {
    id: "track0-email-code",
    hooks: {
      before: [
        {
          matcher: ({ path = "" }) => isCodePath(path) && !isAllowed(path),
          handler: refuse,
        },
        { matcher: ({ path }) => path === SEND_PATH, handler: onlySignIn },
      ],
    },
  };
}
