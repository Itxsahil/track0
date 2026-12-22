import type { EmailConfig } from "../index";

/** An email as it leaves track0, with the sender filled in. */
export interface OutgoingEmail {
  /** What kind of email it is, such as "invitation" or "digest". */
  category?: string;
  from: string;
  html: string;
  /**
   * The same key for the same email, so a provider that supports it can
   * drop a duplicate if track0 retries after a send that did go through.
   */
  idempotencyKey?: string;
  subject: string;
  text: string;
  to: string;
}

export type Send = (email: OutgoingEmail) => Promise<void>;

/**
 * One way of sending email. To add a provider, write one of these in its
 * own file and list it in providers/index.ts; nothing else in track0
 * changes.
 */
export interface EmailProvider {
  /**
   * Builds the sender. Throws if a setting it needs is missing. Read
   * settings by name: the server's settings object may hide secrets from
   * being listed or copied.
   */
  create: (settings: EmailConfig) => Send;
  /** Whether its settings are present, for picking one automatically. */
  isConfigured: (settings: EmailConfig) => boolean;
  /** Shown in the server log at startup, such as "Resend". */
  label: string;
  /** The EMAIL_PROVIDER value that picks it. */
  name: string;
}

/** A send that failed, and whether trying again later may work. */
export class EmailSendError extends Error {
  readonly retryable: boolean;

  constructor(message: string, retryable: boolean, options?: ErrorOptions) {
    super(message, options);
    this.name = "EmailSendError";
    this.retryable = retryable;
  }
}
