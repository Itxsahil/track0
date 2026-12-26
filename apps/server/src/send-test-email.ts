/**
 * Sends one email through the configured provider, to check the setup:
 *   bun run email:test you@example.com
 */
import { testEmail } from "@track0/email";

import { mailer } from "./services";

const [, , to] = process.argv;
if (!to?.includes("@")) {
  console.error("Usage: bun run email:test you@example.com");
  process.exit(1);
}
if (!mailer.enabled) {
  console.error(
    "No email provider is set up: set RESEND_API_KEY or SMTP_URL (see .env.schema)."
  );
  process.exit(1);
}
try {
  await mailer.send(testEmail({ to, provider: mailer.provider }));
  console.info(`Sent a test email to ${to} through ${mailer.provider}.`);
  process.exit(0);
} catch (error) {
  console.error(
    `Sending through ${mailer.provider} failed:`,
    error instanceof Error ? error.message : error
  );
  process.exit(1);
}
