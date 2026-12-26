import { resendProvider } from "./resend";
import { smtpProvider } from "./smtp";
import type { EmailProvider } from "./types";

/**
 * Every way track0 can send email. When EMAIL_PROVIDER is empty, the
 * first one whose settings are present is used, in this order.
 */
export const EMAIL_PROVIDERS: EmailProvider[] = [resendProvider, smtpProvider];

export function findProvider(name: string): EmailProvider | undefined {
  return EMAIL_PROVIDERS.find((provider) => provider.name === name);
}

export type { EmailProvider, OutgoingEmail, Send } from "./types";
export { EmailSendError } from "./types";
