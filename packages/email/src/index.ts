import { EMAIL_PROVIDERS, findProvider } from "./providers";

/**
 * Email settings. A new provider adds its own keys here (such as an API
 * key) and to apps/server/.env.schema.
 */
export interface EmailConfig {
  /** Sender, such as "track0 <no-reply@example.com>". */
  EMAIL_FROM?: string;
  /**
   * Which provider sends: "smtp", "resend" or "log" (print, don't send).
   * Empty picks the first provider whose settings are present.
   */
  EMAIL_PROVIDER?: string;
  /** Resend API key, for EMAIL_PROVIDER=resend. */
  RESEND_API_KEY?: string;
  /** SMTP server, such as smtps://user:password@smtp.example.com:465. */
  SMTP_URL?: string;
}

export interface EmailMessage {
  /** What kind of email it is, such as "invitation" or "digest". */
  category?: string;
  html: string;
  /** The same key for the same email, so a retry can't send it twice. */
  idempotencyKey?: string;
  subject: string;
  text: string;
  to: string;
}

export interface Mailer {
  /** False when no provider is set up: messages are only logged. */
  enabled: boolean;
  /** Which provider sends, such as "Resend", for the startup log. */
  provider: string;
  send: (message: EmailMessage) => Promise<void>;
}

const DEFAULT_FROM = "track0 <no-reply@localhost>";

function logMailer(reason: string): Mailer {
  return {
    enabled: false,
    provider: "none",
    send: (message) => {
      console.info(
        `[email] not sent (${reason}) to ${message.to}: ${message.subject}\n${message.text}`
      );
      return Promise.resolve();
    },
  };
}

/**
 * Sends email through the chosen provider (see providers/). Without one
 * it logs each message instead, so a self-hosted instance works before
 * email is set up. A provider that's named but missing its settings
 * stops the server at startup rather than failing on the first email.
 */
export function createMailer(config: EmailConfig): Mailer {
  const named = config.EMAIL_PROVIDER?.trim().toLowerCase();
  if (named === "log") {
    return logMailer("EMAIL_PROVIDER=log");
  }
  const provider = named
    ? findProvider(named)
    : EMAIL_PROVIDERS.find((candidate) => candidate.isConfigured(config));
  if (named && !provider) {
    const names = EMAIL_PROVIDERS.map((candidate) => candidate.name);
    throw new Error(
      `Unknown EMAIL_PROVIDER "${named}": use ${[...names, "log"].join(", ")}`
    );
  }
  if (!provider) {
    return logMailer("no email provider set up");
  }
  const send = provider.create(config);
  const from = config.EMAIL_FROM || DEFAULT_FROM;
  return {
    enabled: true,
    provider: provider.label,
    send: (message) => send({ ...message, from }),
  };
}

/** A mailer that keeps messages in memory, for tests. */
export function createMemoryMailer(): Mailer & { sent: EmailMessage[] } {
  const sent: EmailMessage[] = [];
  return {
    enabled: true,
    provider: "memory",
    sent,
    send: (message) => {
      sent.push(message);
      return Promise.resolve();
    },
  };
}

export { escapeHtml } from "./html";
export type { EmailProvider } from "./providers";
export { EMAIL_PROVIDERS, EmailSendError } from "./providers";
export type { DigestItem } from "./templates";
export {
  digestEmail,
  invitationEmail,
  signInCodeEmail,
  testEmail,
} from "./templates";
