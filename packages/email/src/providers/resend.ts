import type { EmailProvider } from "./types";
import { EmailSendError } from "./types";

const RESEND_URL = "https://api.resend.com/emails";
const TIMEOUT_MS = 15_000;
/** Resend tag values: letters, digits, underscores and dashes. */
const TAG_VALUE = /^[\w-]{1,256}$/u;

/**
 * Resend, through its HTTP API (no SDK needed). Retries are left to the
 * caller: digests stay unsent and go out on the next run.
 */
export const resendProvider: EmailProvider = {
  name: "resend",
  label: "Resend",
  isConfigured: (settings) => Boolean(settings.RESEND_API_KEY),
  create: (settings) => {
    const key = settings.RESEND_API_KEY;
    if (!key) {
      throw new Error("EMAIL_PROVIDER=resend needs RESEND_API_KEY");
    }
    return async (email) => {
      const headers: Record<string, string> = {
        authorization: `Bearer ${key}`,
        "content-type": "application/json",
      };
      if (email.idempotencyKey) {
        headers["idempotency-key"] = email.idempotencyKey;
      }
      let response: Response;
      try {
        response = await fetch(RESEND_URL, {
          method: "POST",
          headers,
          body: JSON.stringify({
            from: email.from,
            to: [email.to],
            subject: email.subject,
            html: email.html,
            text: email.text,
            tags:
              email.category && TAG_VALUE.test(email.category)
                ? [{ name: "category", value: email.category }]
                : undefined,
          }),
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
      } catch (error) {
        throw new EmailSendError("Couldn't reach Resend", true, {
          cause: error,
        });
      }
      if (response.ok) {
        return;
      }
      const body: unknown = await response.json().catch(() => null);
      const detail =
        body && typeof body === "object" && "message" in body
          ? String(body.message)
          : response.statusText;
      throw new EmailSendError(
        `Resend refused the email (${response.status}): ${detail}`,
        response.status === 429 || response.status >= 500
      );
    };
  },
};
