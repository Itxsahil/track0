import { createTransport } from "nodemailer";

export interface EmailConfig {
  /** Sender, such as "track0 <no-reply@example.com>". */
  EMAIL_FROM?: string;
  /** SMTP server, such as smtps://user:password@smtp.example.com:465. */
  SMTP_URL?: string;
}

export interface EmailMessage {
  html: string;
  subject: string;
  text: string;
  to: string;
}

export interface Mailer {
  /** False when no SMTP server is set: messages are only logged. */
  enabled: boolean;
  send: (message: EmailMessage) => Promise<void>;
}

const DEFAULT_FROM = "track0 <no-reply@localhost>";

/**
 * Sends email through any SMTP server (your own, or a provider's SMTP
 * relay). Without SMTP_URL it logs each message instead, so a self-hosted
 * instance works before email is set up.
 */
export function createMailer(config: EmailConfig): Mailer {
  if (!config.SMTP_URL) {
    return {
      enabled: false,
      send: (message) => {
        console.info(
          `[email] not sent (no SMTP_URL) to ${message.to}: ${message.subject}\n${message.text}`
        );
        return Promise.resolve();
      },
    };
  }
  const transport = createTransport(config.SMTP_URL);
  const from = config.EMAIL_FROM || DEFAULT_FROM;
  return {
    enabled: true,
    send: async (message) => {
      await transport.sendMail({ from, ...message });
    },
  };
}

/** A mailer that keeps messages in memory, for tests. */
export function createMemoryMailer(): Mailer & { sent: EmailMessage[] } {
  const sent: EmailMessage[] = [];
  return {
    enabled: true,
    sent,
    send: (message) => {
      sent.push(message);
      return Promise.resolve();
    },
  };
}

export { escapeHtml } from "./html";
export type { DigestItem } from "./templates";
export { digestEmail, invitationEmail } from "./templates";
