import { describe, expect, test } from "bun:test";

import { createMailer, digestEmail, escapeHtml, invitationEmail } from "../src";

describe("email templates", () => {
  test("escapes text that goes into HTML", () => {
    expect(escapeHtml(`<b>"Tom" & 'Jerry'</b>`)).toBe(
      "&lt;b&gt;&quot;Tom&quot; &amp; &#39;Jerry&#39;&lt;/b&gt;"
    );
  });

  test("an invitation names the workspace and carries the link", () => {
    const message = invitationEmail({
      to: "new@example.com",
      inviterName: "Sam <script>",
      workspaceName: "Acme",
      link: "https://track0.example/invite/abc",
    });
    expect(message.subject).toBe("Sam <script> invited you to Acme on track0");
    expect(message.text).toContain("https://track0.example/invite/abc");
    expect(message.html).toContain('href="https://track0.example/invite/abc"');
    expect(message.html).not.toContain("<script>");
  });

  test("a digest lists each item with its link", () => {
    const message = digestEmail({
      to: "me@example.com",
      inboxUrl: "https://track0.example/acme/inbox",
      settingsNote: "Change it in your inbox.",
      items: [
        {
          identifier: "ENG-1",
          title: "Fix login",
          summary: "Sam assigned you",
          url: "https://track0.example/acme/issue/ENG-1",
          workspaceName: "Acme",
        },
        {
          identifier: "ENG-2",
          title: "Write docs",
          summary: "Sam commented",
          url: "https://track0.example/acme/issue/ENG-2",
          workspaceName: "Acme",
        },
      ],
    });
    expect(message.subject).toBe("2 unread notifications in track0");
    expect(message.text).toContain("ENG-2 Write docs");
    expect(message.html).toContain("https://track0.example/acme/issue/ENG-1");
  });

  test("without a provider the mailer only logs", async () => {
    const mailer = createMailer({});
    expect(mailer.enabled).toBe(false);
    await mailer.send({
      to: "a@example.com",
      subject: "Hi",
      text: "Hi",
      html: "",
    });
  });
});
