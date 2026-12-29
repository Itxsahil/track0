import { escapeHtml } from "./html";
import type { EmailMessage } from "./index";

/** A small, plain layout that renders well in every mail client. */
function layout(title: string, body: string): string {
  return `<!doctype html>
<html>
  <body style="margin:0;padding:24px;background:#f6f6f7;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;color:#1f2023">
    <div style="max-width:520px;margin:0 auto;background:#ffffff;padding:24px;border:1px solid #e4e4e7">
      <p style="margin:0 0 16px;font-size:13px;font-weight:600;color:#71717a">track0</p>
      <h1 style="margin:0 0 16px;font-size:18px">${escapeHtml(title)}</h1>
      ${body}
    </div>
  </body>
</html>`;
}

function button(href: string, label: string): string {
  return `<p style="margin:24px 0"><a href="${escapeHtml(href)}" style="display:inline-block;background:#5e6ad2;color:#ffffff;text-decoration:none;padding:10px 16px;font-size:14px">${escapeHtml(label)}</a></p>`;
}

export function invitationEmail(input: {
  inviterName: string;
  link: string;
  to: string;
  workspaceName: string;
}) {
  const title = `${input.inviterName} invited you to ${input.workspaceName} on track0`;
  const text = [
    `${input.inviterName} invited you to join ${input.workspaceName} on track0.`,
    "",
    `Accept the invitation: ${input.link}`,
    "",
    "The link works for 7 days. If you weren't expecting this, you can ignore it.",
  ].join("\n");
  const html = layout(
    title,
    `<p style="margin:0;font-size:14px;line-height:1.5">${escapeHtml(input.inviterName)} invited you to join <strong>${escapeHtml(input.workspaceName)}</strong> on track0.</p>
      ${button(input.link, "Accept invitation")}
      <p style="margin:0;font-size:12px;color:#71717a">The link works for 7 days. If you weren't expecting this, you can ignore it.</p>`
  );
  return { to: input.to, subject: title, text, html, category: "invitation" };
}

/** The code that signs someone in, first in the subject for notifications. */
export function signInCodeEmail(input: {
  code: string;
  /** Opens the sign-in page with the code filled in. */
  link: string;
  to: string;
}) {
  const subject = `${input.code} is your track0 sign-in code`;
  const note =
    "The code and the button work once, for 10 minutes. If you didn't try to sign in, you can ignore this email.";
  const text = [
    `Sign in to track0: ${input.link}`,
    "",
    `Or enter this code on the sign-in page: ${input.code}`,
    "",
    note,
  ].join("\n");
  const html = layout(
    "Sign in to track0",
    `${button(input.link, "Sign in to track0")}
      <p style="margin:24px 0 0;font-size:14px;line-height:1.5">Or enter this code on the sign-in page:</p>
      <p style="margin:12px 0 24px;font-family:ui-monospace,monospace;font-size:28px;font-weight:600;letter-spacing:6px">${escapeHtml(input.code)}</p>
      <p style="margin:0;font-size:12px;color:#71717a">${escapeHtml(note)}</p>`
  );
  return { to: input.to, subject, text, html, category: "sign-in" };
}

export interface DigestItem {
  /** ENG-142 */
  identifier: string;
  /** Such as "Sam assigned you". */
  summary: string;
  title: string;
  url: string;
  workspaceName: string;
}

export function digestEmail(input: {
  /** The same for a retry of the same digest. */
  idempotencyKey?: string;
  items: DigestItem[];
  inboxUrl: string;
  settingsNote: string;
  to: string;
}) {
  const count = input.items.length;
  const subject =
    count === 1
      ? `1 unread notification: ${input.items[0]?.identifier ?? ""}`
      : `${count} unread notifications in track0`;
  const text = [
    ...input.items.map(
      (item) =>
        `${item.identifier} ${item.title}\n  ${item.summary} (${item.workspaceName})\n  ${item.url}`
    ),
    "",
    `Open your inbox: ${input.inboxUrl}`,
    "",
    input.settingsNote,
  ].join("\n");
  const rows = input.items
    .map(
      (item) =>
        `<tr><td style="padding:8px 0;border-bottom:1px solid #f0f0f2;font-size:14px;line-height:1.4">
          <a href="${escapeHtml(item.url)}" style="color:#1f2023;text-decoration:none"><span style="font-family:ui-monospace,monospace;color:#71717a">${escapeHtml(item.identifier)}</span> ${escapeHtml(item.title)}</a><br>
          <span style="font-size:12px;color:#71717a">${escapeHtml(item.summary)} · ${escapeHtml(item.workspaceName)}</span>
        </td></tr>`
    )
    .join("");
  const html = layout(
    subject,
    `<table style="width:100%;border-collapse:collapse">${rows}</table>
      ${button(input.inboxUrl, "Open inbox")}
      <p style="margin:0;font-size:12px;color:#71717a">${escapeHtml(input.settingsNote)}</p>`
  );
  return {
    to: input.to,
    subject,
    text,
    html,
    category: "digest",
    idempotencyKey: input.idempotencyKey,
  };
}

/** Checks that email works, from the email:test command. */
export function testEmail(input: {
  provider: string;
  to: string;
}): EmailMessage {
  const text = `This is a test from track0. If you can read it, email through ${input.provider} works.`;
  return {
    to: input.to,
    subject: "track0 test email",
    text,
    html: `<p>${escapeHtml(text)}</p>`,
    category: "test",
  };
}
