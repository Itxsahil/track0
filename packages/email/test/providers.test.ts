import { afterEach, describe, expect, test } from "bun:test";

import {
  createMailer,
  digestEmail,
  EmailSendError,
  invitationEmail,
} from "../src/index";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

interface Captured {
  body: Record<string, unknown>;
  headers: Headers;
  url: string;
}

/** Answers like Resend, recording what was sent. */
function fakeResend(status = 200, body: unknown = { id: "email-1" }) {
  const calls: Captured[] = [];
  globalThis.fetch = Object.assign(
    (input: Request | string | URL, init?: RequestInit) => {
      calls.push({
        url: String(input),
        headers: new Headers(init?.headers),
        body: JSON.parse(String(init?.body)),
      });
      return Promise.resolve(Response.json(body, { status }));
    },
    { preconnect: realFetch.preconnect }
  );
  return calls;
}

const message = {
  to: "ada@example.com",
  subject: "Hi",
  text: "Hello",
  html: "<p>Hello</p>",
};

describe("choosing a provider", () => {
  test("by which settings are present, Resend first", () => {
    expect(createMailer({}).enabled).toBe(false);
    expect(createMailer({ SMTP_URL: "smtp://localhost:2525" }).provider).toBe(
      "SMTP"
    );
    expect(createMailer({ RESEND_API_KEY: "re_test" }).provider).toBe("Resend");
    expect(
      createMailer({
        RESEND_API_KEY: "re_test",
        SMTP_URL: "smtp://localhost:2525",
      }).provider
    ).toBe("Resend");
  });

  test("reads settings by name, as the server's settings hide secrets from copies", () => {
    const settings = {};
    Object.defineProperty(settings, "RESEND_API_KEY", {
      value: "re_test",
      enumerable: false,
    });
    expect({ ...settings }).toEqual({});
    expect(createMailer(settings).provider).toBe("Resend");
  });

  test("EMAIL_PROVIDER decides, and a missing setting stops startup", () => {
    const both = {
      RESEND_API_KEY: "re_test",
      SMTP_URL: "smtp://localhost:2525",
    };
    expect(createMailer({ ...both, EMAIL_PROVIDER: "smtp" }).provider).toBe(
      "SMTP"
    );
    expect(createMailer({ ...both, EMAIL_PROVIDER: "log" }).enabled).toBe(
      false
    );
    expect(() => createMailer({ EMAIL_PROVIDER: "resend" })).toThrow(
      "RESEND_API_KEY"
    );
    expect(() => createMailer({ EMAIL_PROVIDER: "carrier-pigeon" })).toThrow(
      'Unknown EMAIL_PROVIDER "carrier-pigeon"'
    );
  });
});

describe("Resend", () => {
  test("posts the email to the API with the key, sender, category and idempotency key", async () => {
    const calls = fakeResend();
    const mailer = createMailer({
      RESEND_API_KEY: "re_test",
      EMAIL_FROM: "track0 <hi@track0.example>",
    });
    await mailer.send({
      ...message,
      category: "digest",
      idempotencyKey: "digest-u1-abc",
    });
    expect(calls).toHaveLength(1);
    const [call] = calls;
    expect(call?.url).toBe("https://api.resend.com/emails");
    expect(call?.headers.get("authorization")).toBe("Bearer re_test");
    expect(call?.headers.get("idempotency-key")).toBe("digest-u1-abc");
    expect(call?.body).toEqual({
      from: "track0 <hi@track0.example>",
      to: ["ada@example.com"],
      subject: "Hi",
      html: "<p>Hello</p>",
      text: "Hello",
      tags: [{ name: "category", value: "digest" }],
    });
  });

  test("no idempotency key or tag unless given, and a default sender", async () => {
    const calls = fakeResend();
    await createMailer({ RESEND_API_KEY: "re_test" }).send(message);
    expect(calls[0]?.headers.has("idempotency-key")).toBe(false);
    expect(calls[0]?.body.tags).toBeUndefined();
    expect(calls[0]?.body.from).toBe("track0 <no-reply@localhost>");
  });

  test("refusals say why, and whether a retry may work", async () => {
    const mailer = createMailer({ RESEND_API_KEY: "re_test" });
    fakeResend(422, {
      name: "validation_error",
      message: "The from address isn't verified",
    });
    const refused = await mailer.send(message).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(EmailSendError);
    expect(refused instanceof EmailSendError && refused.message).toBe(
      "Resend refused the email (422): The from address isn't verified"
    );
    expect(refused instanceof EmailSendError && refused.retryable).toBe(false);

    fakeResend(429, { message: "Too many requests" });
    const limited = await mailer.send(message).catch((error: unknown) => error);
    expect(limited instanceof EmailSendError && limited.retryable).toBe(true);

    globalThis.fetch = Object.assign(
      () => Promise.reject(new TypeError("connection refused")),
      { preconnect: realFetch.preconnect }
    );
    const unreachable = await mailer
      .send(message)
      .catch((error: unknown) => error);
    expect(unreachable instanceof EmailSendError && unreachable.retryable).toBe(
      true
    );
  });
});

describe("templates carry what providers use", () => {
  test("categories, and the digest's key", () => {
    expect(
      invitationEmail({
        to: "a@example.com",
        link: "https://x/invite/1",
        workspaceName: "Acme",
        inviterName: "Sam",
      }).category
    ).toBe("invitation");
    const digest = digestEmail({
      to: "a@example.com",
      items: [],
      inboxUrl: "https://x/acme/inbox",
      settingsNote: "",
      idempotencyKey: "digest-1",
    });
    expect(digest).toMatchObject({
      category: "digest",
      idempotencyKey: "digest-1",
    });
  });
});
