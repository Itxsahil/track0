import type { Mailer } from "@track0/email";
import { signInCodeEmail } from "@track0/email";
import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { emailOTP } from "better-auth/plugins/email-otp";

import type { SignInMethods } from "./methods";
import { refuseThrowawaySignUp } from "./throwaway-email";

const CODE_TTL_SECONDS = 60 * 10;
const SEND_PATH = "/email-otp/send-verification-otp";

/** The name a new account starts with: "ada" for ada@example.com. */
export function nameFromEmail(email: string) {
  return email.split("@")[0] || email;
}

/**
 * The link in the code email: the login page, with the email and code
 * after the "#". That part of an address never reaches a server or a
 * Referer header, and the page asks for one click before using the code,
 * so an email scanner that opens every link can't spend it.
 */
export function signInLink(webOrigin: string, email: string, code: string) {
  const link = new URL("/login", webOrigin);
  link.hash = new URLSearchParams({ email, code }).toString();
  return link.toString();
}

/**
 * Signing in with a code sent by email, as in Linear: the email has the
 * code to type and a link that fills it in. A new email gets an account,
 * and one that already has an account signs in to it, so there's no
 * separate sign-up and no password. Using the code proves the person owns
 * the address; any password and sessions from before that was proven go
 * (see dropUnprovenAccess).
 */
export function emailCode(
  mailer: Mailer,
  options: { development: boolean; webOrigin: string }
) {
  return emailOTP({
    expiresIn: CODE_TTL_SECONDS,
    storeOTP: "hashed",
    sendVerificationOTP: async ({ email, otp }) => {
      if (options.development) {
        // Test accounts often have addresses that can't get email.
        console.info(`[sign-in] code for ${email}: ${otp}`);
      }
      if (mailer.enabled) {
        await mailer.send(
          signInCodeEmail({
            to: email,
            code: otp,
            link: signInLink(options.webOrigin, email, otp),
          })
        );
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
  const onlySignIn = createAuthMiddleware(async (ctx) => {
    if (ctx.body?.type !== "sign-in") {
      throw new APIError("BAD_REQUEST", {
        message: "Codes are only for signing in",
      });
    }
    // Say so before sending a code that couldn't make an account anyway.
    const email = String(ctx.body?.email ?? "");
    const existing = await ctx.context.internalAdapter.findUserByEmail(email);
    if (!existing) {
      await refuseThrowawaySignUp(ctx.context.adapter, email);
    }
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
