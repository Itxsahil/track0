import { createTransport } from "nodemailer";

import type { EmailProvider } from "./types";

/** Any SMTP server: your own, or a provider's SMTP relay. */
export const smtpProvider: EmailProvider = {
  name: "smtp",
  label: "SMTP",
  isConfigured: (settings) => Boolean(settings.SMTP_URL),
  create: (settings) => {
    if (!settings.SMTP_URL) {
      throw new Error("EMAIL_PROVIDER=smtp needs SMTP_URL");
    }
    const transport = createTransport(settings.SMTP_URL);
    return async (email) => {
      await transport.sendMail({
        from: email.from,
        to: email.to,
        subject: email.subject,
        text: email.text,
        html: email.html,
      });
    };
  },
};
