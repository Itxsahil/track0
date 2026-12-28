import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  mock,
  test,
} from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { call } from "@orpc/server";
import { createAuth, signInMethods } from "@track0/auth";
import { CLIENT_IP_HEADER } from "@track0/auth/audit";
import { isThrowawayEmail } from "@track0/auth/throwaway-email";
import {
  account,
  member,
  session as sessionTable,
  ssoProvider,
  user,
} from "@track0/db/schema/auth";
import { workspaceSecurity } from "@track0/db/schema/tracker";
import { createMemoryMailer } from "@track0/email";
import { spawnSync } from "bun";
import { and, eq } from "drizzle-orm";
import * as samlify from "samlify";
import { z } from "zod";

import { appRouter } from "../src/routers/index";
import {
  addMember,
  contextFor,
  createUser,
  db,
  migrateFresh,
  truncateAll,
} from "./helpers";

// Domain verification looks up a DNS TXT record. Answer it from this map
// for test domains and pass everything else to the real resolver, since
// other test files share the module.
const txtRecords = new Map<string, string[]>();
const realDns = await import("node:dns/promises");
const resolveTxt = (name: string): Promise<string[][]> => {
  if (name.endsWith(".test")) {
    return Promise.resolve(
      (txtRecords.get(name) ?? []).map((value) => [value])
    );
  }
  return realDns.resolveTxt(name);
};
// Test hosts resolve to a public address, except internal.* ones, which
// stand in for a provider on a private network.
const lookup = ((hostname: string, options?: unknown) => {
  if (hostname.endsWith(".test")) {
    const address = hostname.startsWith("internal.")
      ? "10.0.0.5"
      : "93.184.216.34";
    return Promise.resolve([{ address, family: 4 }]);
  }
  return realDns.lookup(hostname, options as never);
}) as typeof realDns.lookup;
mock.module("node:dns/promises", () => ({
  ...realDns,
  default: { ...realDns, resolveTxt, lookup },
  resolveTxt,
  lookup,
}));

// samlify validates messages against the SAML schema only when given a
// validator; the signature checks below are what these tests are about.
samlify.setSchemaValidator({ validate: () => Promise.resolve("skipped") });

/** A throwaway IdP signing key and certificate, made for this run. */
function makeSigningKey() {
  const dir = mkdtempSync(join(tmpdir(), "track0-sso-"));
  const keyPath = join(dir, "idp.key");
  const certPath = join(dir, "idp.crt");
  const result = spawnSync([
    "openssl",
    "req",
    "-x509",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-keyout",
    keyPath,
    "-out",
    certPath,
    "-days",
    "2",
    "-subj",
    "/CN=track0 test IdP",
  ]);
  if (result.exitCode !== 0) {
    throw new Error(`openssl failed: ${result.stderr.toString()}`);
  }
  const key = readFileSync(keyPath, "utf8");
  const cert = readFileSync(certPath, "utf8");
  rmSync(dir, { recursive: true, force: true });
  return { key, cert };
}

const SERVER = "http://localhost:3000";
const WEB = "http://localhost:3001";
const IDP_ENTITY = "https://idp.example.test/metadata";
const IDP_SSO_URL = "https://idp.example.test/sso";

const BASE_CONFIG = {
  BETTER_AUTH_SECRET: "an-sso-test-secret-that-is-long-enough-to-use",
  BETTER_AUTH_URL: SERVER,
  CORS_ORIGIN: WEB,
};
const auth = createAuth(
  {
    ...BASE_CONFIG,
    AUTH_GOOGLE: true,
    GOOGLE_CLIENT_ID: "google-test-client",
    GOOGLE_CLIENT_SECRET: "google-test-secret",
    AUTH_GITHUB: true,
    GITHUB_CLIENT_ID: "github-test-client",
    GITHUB_CLIENT_SECRET: "github-test-secret",
  },
  db,
  createMemoryMailer()
);

const idpKey = makeSigningKey();
const otherKey = makeSigningKey();

beforeAll(migrateFresh);
beforeEach(() => {
  txtRecords.clear();
  return truncateAll();
});
afterAll(() => mock.restore());

const cookieOf = (response: Response) =>
  response.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ");

async function signUp(name: string, email?: string) {
  const response = await auth.api.signUpEmail({
    body: {
      name,
      email:
        email ?? `${name.toLowerCase()}-${crypto.randomUUID()}@example.com`,
      password: "password1234",
    },
    asResponse: true,
  });
  const { user: created } = z
    .object({ user: z.object({ id: z.string(), email: z.string() }) })
    .parse(await response.json());
  const headers = new Headers({
    cookie: cookieOf(response),
    [CLIENT_IP_HEADER]: "198.51.100.9",
    "user-agent": "sso-test",
  });
  return { headers, id: created.id, email: created.email };
}

type Person = Awaited<ReturnType<typeof signUp>>;

async function workspaceOf(owner: Person, name = "Acme") {
  return await auth.api.createOrganization({
    headers: owner.headers,
    body: { name, slug: `${name.toLowerCase()}-${crypto.randomUUID()}` },
  });
}

const randomDomain = () => `acme-${crypto.randomUUID().slice(0, 8)}.test`;
const randomProviderId = () => `acme-${crypto.randomUUID().slice(0, 8)}`;

/** A SAML connection as the Settings → SSO page registers one. */
function samlBody(input: {
  domain: string;
  organizationId?: string;
  providerId: string;
}) {
  return {
    providerId: input.providerId,
    organizationId: input.organizationId,
    domain: input.domain,
    issuer: `${SERVER}/api/auth/sso/saml2/sp/metadata?providerId=${input.providerId}`,
    samlConfig: {
      entryPoint: IDP_SSO_URL,
      cert: idpKey.cert,
      wantAssertionsSigned: true,
      idpMetadata: { entityID: IDP_ENTITY },
      spMetadata: {},
    },
  };
}

/** Status code of a rejected Better Auth call, or "ok". */
async function statusOf(promise: Promise<unknown>) {
  try {
    await promise;
    return "ok";
  } catch (error) {
    if (error && typeof error === "object" && "status" in error) {
      return String(error.status);
    }
    throw error;
  }
}

/** Publishes the DNS record the provider asks for, then verifies it. */
async function verifyDomain(
  admin: Person,
  providerId: string,
  domain: string,
  token: string
) {
  const name = `_track0-sso-${providerId}`;
  txtRecords.set(`${name}.${domain}`, [`${name}=${token}`]);
  await auth.api.verifyDomain({ headers: admin.headers, body: { providerId } });
}

async function connectedWorkspace() {
  const ada = await signUp("Ada");
  const workspace = await workspaceOf(ada);
  const domain = randomDomain();
  const providerId = randomProviderId();
  const registered = await auth.api.registerSSOProvider({
    headers: ada.headers,
    body: samlBody({ providerId, domain, organizationId: workspace.id }),
  });
  return { ada, workspace, domain, providerId, registered };
}

/** The IdP's view of track0: built from the metadata track0 publishes. */
async function serviceProviderFor(providerId: string) {
  const response = await auth.handler(
    new Request(
      `${SERVER}/api/auth/sso/saml2/sp/metadata?providerId=${providerId}`
    )
  );
  expect(response.status).toBe(200);
  return samlify.ServiceProvider({ metadata: await response.text() });
}

function identityProvider(key: { cert: string; key: string }) {
  return samlify.IdentityProvider({
    entityID: IDP_ENTITY,
    privateKey: key.key,
    signingCert: key.cert,
    singleSignOnService: [
      {
        Binding: "urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect",
        Location: IDP_SSO_URL,
      },
    ],
  });
}

/**
 * Starts SSO for an email the way the login page does, has the IdP answer
 * as `email`, and posts the answer back to track0. Returns track0's
 * response to the browser.
 */
async function signInThroughIdp(input: {
  answerAs: string;
  email: string;
  providerId: string;
  signWith?: { cert: string; key: string };
}) {
  const started = await auth.api.signInSSO({
    body: { email: input.email, callbackURL: `${WEB}/after-sso` },
  });
  const redirect = new URL(started.url);
  expect(`${redirect.origin}${redirect.pathname}`).toBe(IDP_SSO_URL);
  const sp = await serviceProviderFor(input.providerId);
  const idp = identityProvider(input.signWith ?? idpKey);
  const request = await idp.parseLoginRequest(sp, "redirect", {
    query: Object.fromEntries(redirect.searchParams),
    octetString: redirect.search.slice(1),
  });
  const answer = await idp.createLoginResponse(sp, { ...request }, "post", {
    email: input.answerAs,
  });
  const form = new URLSearchParams({
    SAMLResponse: answer.context,
    RelayState: redirect.searchParams.get("RelayState") ?? "",
  });
  return await auth.handler(
    new Request(`${SERVER}/api/auth/sso/saml2/sp/acs/${input.providerId}`, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        [CLIENT_IP_HEADER]: "203.0.113.20",
        "user-agent": "sso-browser",
      },
      body: form,
      redirect: "manual",
    })
  );
}

async function auditActions(workspaceId: string) {
  const reader = await createUser("Reader");
  await addMember(workspaceId, reader.id, "owner");
  const log = await call(
    appRouter.auditLog.list,
    { workspaceId, area: undefined },
    { context: contextFor(reader) }
  );
  return log.entries;
}

describe("SSO connections", () => {
  test("only owners and admins add one, and only to their workspace", async () => {
    const ada = await signUp("Ada");
    const bob = await signUp("Bob");
    const workspace = await workspaceOf(ada);
    await addMember(workspace.id, bob.id, "member");
    const body = samlBody({
      providerId: randomProviderId(),
      domain: randomDomain(),
      organizationId: workspace.id,
    });

    expect(
      await statusOf(
        auth.api.registerSSOProvider({ headers: bob.headers, body })
      )
    ).toBe("FORBIDDEN");
    // A connection outside any workspace could claim any domain.
    expect(
      await statusOf(
        auth.api.registerSSOProvider({
          headers: ada.headers,
          body: { ...body, organizationId: undefined },
        })
      )
    ).toBe("BAD_REQUEST");
    expect(
      await statusOf(
        auth.api.registerSSOProvider({
          headers: ada.headers,
          body: { ...body, providerId: "Bad Id!" },
        })
      )
    ).toBe("BAD_REQUEST");
    expect(
      await statusOf(
        auth.api.registerSSOProvider({
          headers: ada.headers,
          body: { ...body, domain: "not a domain" },
        })
      )
    ).toBe("BAD_REQUEST");

    const created = await auth.api.registerSSOProvider({
      headers: ada.headers,
      body,
    });
    expect(created.domainVerified).toBe(false);
    expect(created.domainVerificationToken).toBeString();
  });

  test("the domain is verified through DNS, once per workspace", async () => {
    const { ada, workspace, domain, providerId, registered } =
      await connectedWorkspace();

    // No record yet.
    expect(
      await statusOf(
        auth.api.verifyDomain({ headers: ada.headers, body: { providerId } })
      )
    ).toBe("BAD_GATEWAY");
    await verifyDomain(
      ada,
      providerId,
      domain,
      registered.domainVerificationToken ?? ""
    );
    const [row] = await db
      .select()
      .from(ssoProvider)
      .where(eq(ssoProvider.providerId, providerId));
    expect(row?.domainVerified).toBe(true);

    // Another workspace can't claim the domain, or a subdomain of it.
    const eve = await signUp("Eve");
    const other = await workspaceOf(eve, "Other");
    const claims = await Promise.all(
      [domain, `eu.${domain}`].map((claimed) =>
        statusOf(
          auth.api.registerSSOProvider({
            headers: eve.headers,
            body: samlBody({
              providerId: randomProviderId(),
              domain: claimed,
              organizationId: other.id,
            }),
          })
        )
      )
    );
    expect(claims).toEqual(["CONFLICT", "CONFLICT"]);

    const entries = await auditActions(workspace.id);
    expect(entries.map((entry) => entry.action).slice(0, 2)).toEqual([
      "sso.domain_verified",
      "sso.provider_added",
    ]);
    expect(entries[1]).toMatchObject({
      actorName: "Ada",
      targetName: domain,
      data: { type: "saml" },
      ip: "198.51.100.9",
    });
  });

  test("an unverified claim elsewhere can't be verified once a domain is taken", async () => {
    const eve = await signUp("Eve");
    const other = await workspaceOf(eve, "Other");
    const { ada, domain, providerId, registered } = await connectedWorkspace();
    // Eve registers first-come but can't publish DNS for the domain…
    const squatterId = randomProviderId();
    await auth.api.registerSSOProvider({
      headers: eve.headers,
      body: samlBody({
        providerId: squatterId,
        domain,
        organizationId: other.id,
      }),
    });
    await verifyDomain(
      ada,
      providerId,
      domain,
      registered.domainVerificationToken ?? ""
    );
    // …and even with a record for it, verifying now is refused.
    const token = await auth.api.requestDomainVerification({
      headers: eve.headers,
      body: { providerId: squatterId },
    });
    const name = `_track0-sso-${squatterId}`;
    txtRecords.set(`${name}.${domain}`, [
      `${name}=${token.domainVerificationToken}`,
    ]);
    expect(
      await statusOf(
        auth.api.verifyDomain({
          headers: eve.headers,
          body: { providerId: squatterId },
        })
      )
    ).toBe("CONFLICT");
  });

  test("changes and removal are audited", async () => {
    const { ada, workspace, providerId } = await connectedWorkspace();
    const domain = randomDomain();
    await auth.api.updateSSOProvider({
      headers: ada.headers,
      body: { providerId, domain },
    });
    await auth.api.deleteSSOProvider({
      headers: ada.headers,
      body: { providerId },
    });
    const entries = await auditActions(workspace.id);
    expect(entries.map((entry) => entry.action).slice(0, 3)).toEqual([
      "sso.provider_removed",
      "sso.provider_changed",
      "sso.provider_added",
    ]);
    expect(entries[1]?.data).toMatchObject({
      changed: ["domain"],
      to: domain,
    });
  });
});

describe("signing in with SAML", () => {
  test("waits for the domain to be verified", async () => {
    const { domain } = await connectedWorkspace();
    expect(
      await statusOf(
        auth.api.signInSSO({
          body: { email: `grace@${domain}`, callbackURL: `${WEB}/` },
        })
      )
    ).toBe("NOT_FOUND");
  });

  test("a new person signs in, gets an account and joins the workspace", async () => {
    const { ada, workspace, domain, providerId, registered } =
      await connectedWorkspace();
    await verifyDomain(
      ada,
      providerId,
      domain,
      registered.domainVerificationToken ?? ""
    );
    const email = `grace@${domain}`;

    const response = await signInThroughIdp({
      email,
      answerAs: email,
      providerId,
    });
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(`${WEB}/after-sso`);
    const session = await auth.api.getSession({
      headers: new Headers({ cookie: cookieOf(response) }),
    });
    expect(session?.user.email).toBe(email);

    const [joined] = await db
      .select({ role: member.role })
      .from(member)
      .where(
        and(
          eq(member.organizationId, workspace.id),
          eq(member.userId, session?.user.id ?? "")
        )
      );
    expect(joined?.role).toBe("member");

    const entries = await auditActions(workspace.id);
    expect(entries[0]).toMatchObject({
      action: "member.joined",
      data: { role: "member", via: "sso" },
      ip: "203.0.113.20",
      userAgent: "sso-browser",
    });
    expect(entries[0]?.targetName).toContain(email);

    // Signing in again neither duplicates the membership nor the entry.
    const second = await signInThroughIdp({
      email,
      answerAs: email,
      providerId,
    });
    expect(second.headers.get("location")).toBe(`${WEB}/after-sso`);
    const again = await auditActions(workspace.id);
    expect(
      again.filter((entry) => entry.action === "member.joined")
    ).toHaveLength(1);
  });

  test("someone who already has a password account keeps that account", async () => {
    const { ada, workspace, domain, providerId, registered } =
      await connectedWorkspace();
    await verifyDomain(
      ada,
      providerId,
      domain,
      registered.domainVerificationToken ?? ""
    );
    const grace = await signUp("Grace", `grace@${domain}`);

    const response = await signInThroughIdp({
      email: grace.email,
      answerAs: grace.email,
      providerId,
    });
    expect(response.status).toBe(302);
    const session = await auth.api.getSession({
      headers: new Headers({ cookie: cookieOf(response) }),
    });
    expect(session?.user.id).toBe(grace.id);
    const accounts = await db
      .select({ providerId: account.providerId })
      .from(account)
      .where(eq(account.userId, grace.id));
    expect(accounts.map((row) => row.providerId).sort()).toEqual(
      ["credential", providerId].sort()
    );
    const [joined] = await db
      .select()
      .from(member)
      .where(
        and(
          eq(member.organizationId, workspace.id),
          eq(member.userId, grace.id)
        )
      );
    expect(joined).toBeDefined();
  });

  test("refuses an email outside the workspace's domain", async () => {
    const { ada, domain, providerId, registered } = await connectedWorkspace();
    await verifyDomain(
      ada,
      providerId,
      domain,
      registered.domainVerificationToken ?? ""
    );

    const response = await signInThroughIdp({
      email: `grace@${domain}`,
      answerAs: "victim@gmail.com",
      providerId,
    });
    expect(response.headers.get("location")).toContain(
      "error=email_domain_mismatch"
    );
    expect(response.headers.getSetCookie().join()).not.toContain(
      "session_token="
    );
    const created = await db
      .select()
      .from(user)
      .where(eq(user.email, "victim@gmail.com"));
    expect(created).toHaveLength(0);
  });

  test("refuses an answer signed with another key", async () => {
    const { ada, domain, providerId, registered } = await connectedWorkspace();
    await verifyDomain(
      ada,
      providerId,
      domain,
      registered.domainVerificationToken ?? ""
    );
    const email = `mallory@${domain}`;

    const response = await signInThroughIdp({
      email,
      answerAs: email,
      providerId,
      signWith: otherKey,
    });
    expect(response.headers.getSetCookie().join()).not.toContain(
      "session_token="
    );
    const created = await db.select().from(user).where(eq(user.email, email));
    expect(created).toHaveLength(0);
  });

  test("email sign-in only uses the provider that verified the domain", async () => {
    const { ada, domain, providerId, registered } = await connectedWorkspace();
    const eve = await signUp("Eve");
    const other = await workspaceOf(eve, "Other");
    // An unverified claim on a subdomain, registered before verification.
    await auth.api.registerSSOProvider({
      headers: eve.headers,
      body: samlBody({
        providerId: randomProviderId(),
        domain: `eu.${domain}`,
        organizationId: other.id,
      }),
    });
    await verifyDomain(
      ada,
      providerId,
      domain,
      registered.domainVerificationToken ?? ""
    );
    const email = `grace@eu.${domain}`;
    const response = await signInThroughIdp({
      email,
      answerAs: email,
      providerId,
    });
    expect(response.status).toBe(302);
  });
});

describe("OpenID Connect connections", () => {
  const ISSUER = "https://login.oidc.test/tenant";
  const discoveryDoc = (issuer: string) => ({
    issuer,
    authorization_endpoint: `${issuer}/authorize`,
    token_endpoint: `${issuer}/token`,
    jwks_uri: `${issuer}/keys`,
    userinfo_endpoint: `${issuer}/userinfo`,
    token_endpoint_auth_methods_supported: ["client_secret_post"],
  });

  /** Serves discovery documents for *.oidc.test; everything else is real. */
  function serveDiscovery(answer: (url: string) => unknown) {
    const realFetch = globalThis.fetch;
    const fetched: string[] = [];
    const fake = (input: Request | string | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      if (new URL(url).hostname.endsWith("oidc.test")) {
        fetched.push(url);
        return Promise.resolve(Response.json(answer(url)));
      }
      return realFetch(input, init);
    };
    globalThis.fetch = Object.assign(fake, {
      preconnect: realFetch.preconnect,
    });
    return {
      fetched,
      restore: () => {
        globalThis.fetch = realFetch;
      },
    };
  }

  async function register(issuer: string) {
    const ada = await signUp("Ada");
    const workspace = await workspaceOf(ada);
    const providerId = randomProviderId();
    const result = auth.api.registerSSOProvider({
      headers: ada.headers,
      body: {
        providerId,
        organizationId: workspace.id,
        domain: randomDomain(),
        issuer,
        oidcConfig: { clientId: "track0", clientSecret: "not-a-secret" },
      },
    });
    return { ada, providerId, result };
  }

  test("reads the provider's discovery document and stores its endpoints", async () => {
    const discovery = serveDiscovery(() => discoveryDoc(ISSUER));
    try {
      const { providerId, result } = await register(ISSUER);
      expect(await statusOf(result)).toBe("ok");
      expect(discovery.fetched).toEqual([
        `${ISSUER}/.well-known/openid-configuration`,
      ]);
      const [row] = await db
        .select({ oidcConfig: ssoProvider.oidcConfig })
        .from(ssoProvider)
        .where(eq(ssoProvider.providerId, providerId));
      expect(JSON.parse(row?.oidcConfig ?? "{}")).toMatchObject({
        authorizationEndpoint: `${ISSUER}/authorize`,
        tokenEndpoint: `${ISSUER}/token`,
        jwksEndpoint: `${ISSUER}/keys`,
        userInfoEndpoint: `${ISSUER}/userinfo`,
        tokenEndpointAuthentication: "client_secret_post",
      });
    } finally {
      discovery.restore();
    }
  });

  test("refuses a provider on a private network without fetching it", async () => {
    const discovery = serveDiscovery(() =>
      discoveryDoc("https://internal.oidc.test")
    );
    try {
      const { result } = await register("https://internal.oidc.test");
      const error = await result.then(
        () => null,
        (caught: unknown) => caught
      );
      expect(error instanceof Error && error.message).toContain(
        "private network"
      );
      expect(discovery.fetched).toEqual([]);
    } finally {
      discovery.restore();
    }
  });

  test("refuses a discovery document for another issuer", async () => {
    const discovery = serveDiscovery(() =>
      discoveryDoc("https://login.oidc.test/someone-else")
    );
    try {
      const { result } = await register(ISSUER);
      const error = await result.then(
        () => null,
        (caught: unknown) => caught
      );
      expect(error instanceof Error && error.message).toContain(
        "says its issuer is https://login.oidc.test/someone-else"
      );
    } finally {
      discovery.restore();
    }
  });

  test("a new issuer gets its own endpoints", async () => {
    const discovery = serveDiscovery((url) =>
      discoveryDoc(url.replace("/.well-known/openid-configuration", ""))
    );
    try {
      const { ada, providerId, result } = await register(ISSUER);
      await result;
      const moved = "https://login.oidc.test/new-tenant";
      await auth.api.updateSSOProvider({
        headers: ada.headers,
        body: { providerId, issuer: moved },
      });
      const [row] = await db
        .select({ oidcConfig: ssoProvider.oidcConfig })
        .from(ssoProvider)
        .where(eq(ssoProvider.providerId, providerId));
      expect(JSON.parse(row?.oidcConfig ?? "{}")).toMatchObject({
        tokenEndpoint: `${moved}/token`,
        jwksEndpoint: `${moved}/keys`,
      });
    } finally {
      discovery.restore();
    }
  });
});

/** Who Google or GitHub says is signing in, in the fake below. */
interface SocialProfile {
  email: string;
  id: string;
  verified: boolean;
}

const unsignedJwt = (payload: object) =>
  [{ alg: "none", typ: "JWT" }, payload, "signature"]
    .map((part) =>
      Buffer.from(
        typeof part === "string" ? part : JSON.stringify(part)
      ).toString("base64url")
    )
    .join(".");

/**
 * Stands in for Google's and GitHub's token and profile endpoints, which
 * Better Auth calls once the provider sends the browser back. Everything
 * else goes to the real fetch.
 */
function serveSocial(profile: SocialProfile) {
  const realFetch = globalThis.fetch;
  const fake = (input: Request | string | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    const answers: Record<string, unknown> = {
      "https://github.com/login/oauth/access_token": {
        access_token: "gho_test",
        token_type: "bearer",
        scope: "read:user,user:email",
      },
      "https://api.github.com/user": {
        id: Number(profile.id),
        login: `user${profile.id}`,
        name: "Grace Hopper",
        email: profile.email,
        avatar_url: "",
      },
      "https://api.github.com/user/emails": [
        { email: profile.email, primary: true, verified: profile.verified },
      ],
      "https://oauth2.googleapis.com/token": {
        access_token: "ya29.test",
        expires_in: 3600,
        token_type: "Bearer",
        id_token: unsignedJwt({
          iss: "https://accounts.google.com",
          aud: "google-test-client",
          sub: profile.id,
          email: profile.email,
          email_verified: profile.verified,
          name: "Grace Hopper",
          iat: Math.floor(Date.now() / 1000),
          exp: Math.floor(Date.now() / 1000) + 3600,
        }),
      },
    };
    const answer = answers[url.split("?")[0] ?? ""];
    return answer === undefined
      ? realFetch(input, init)
      : Promise.resolve(Response.json(answer));
  };
  globalThis.fetch = Object.assign(fake, { preconnect: realFetch.preconnect });
  return () => {
    globalThis.fetch = realFetch;
  };
}

/**
 * Signs in with Google or GitHub the way the login page does: start, let
 * the provider "approve", and follow the browser back to track0's
 * callback. Returns where track0 sends the browser, and the user it
 * signed in, if any.
 */
async function signInWith(
  provider: "github" | "google",
  profile: SocialProfile
) {
  const restore = serveSocial(profile);
  try {
    const started = await auth.handler(
      new Request(`${SERVER}/api/auth/sign-in/social`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: WEB },
        body: JSON.stringify({
          provider,
          callbackURL: `${WEB}/done`,
          errorCallbackURL: `${WEB}/login?method=social`,
        }),
      })
    );
    expect(started.status).toBe(200);
    const { url } = z.object({ url: z.string() }).parse(await started.json());
    const state = new URL(url).searchParams.get("state") ?? "";
    const back = await auth.handler(
      new Request(
        `${SERVER}/api/auth/callback/${provider}?code=test-code&state=${encodeURIComponent(state)}`,
        { headers: { cookie: cookieOf(started) }, redirect: "manual" }
      )
    );
    const session = await auth.api.getSession({
      headers: new Headers({ cookie: cookieOf(back) }),
    });
    return {
      location: back.headers.get("location") ?? "",
      userId: session?.user.id ?? null,
    };
  } finally {
    restore();
  }
}

const usersWithEmail = (email: string) =>
  db.select({ id: user.id }).from(user).where(eq(user.email, email));

const providersOf = async (userId: string) =>
  (
    await db
      .select({ providerId: account.providerId })
      .from(account)
      .where(eq(account.userId, userId))
  )
    .map((row) => row.providerId)
    .sort();

let lastSocialId = 1000;
const socialId = () => {
  lastSocialId += 1;
  return String(lastSocialId);
};

describe("one person is one user, whichever way they sign in", () => {
  test("GitHub, then Google, then SSO sign in to the same user", async () => {
    const { ada, domain, providerId, registered } = await connectedWorkspace();
    await verifyDomain(
      ada,
      providerId,
      domain,
      registered.domainVerificationToken ?? ""
    );
    const email = `grace@${domain}`;

    const github = await signInWith("github", {
      id: socialId(),
      email,
      verified: true,
    });
    expect(github.location).toBe(`${WEB}/done`);
    expect(github.userId).not.toBeNull();

    const google = await signInWith("google", {
      id: socialId(),
      email,
      verified: true,
    });
    expect(google.userId).toBe(github.userId);

    const sso = await signInThroughIdp({
      email,
      answerAs: email,
      providerId,
    });
    expect(sso.status).toBe(302);
    const ssoSession = await auth.api.getSession({
      headers: new Headers({ cookie: cookieOf(sso) }),
    });
    expect(ssoSession?.user.id ?? null).toBe(github.userId);

    expect(await usersWithEmail(email)).toHaveLength(1);
    expect(await providersOf(github.userId ?? "")).toEqual(
      ["github", "google", providerId].sort()
    );
  });

  test("someone who signed up through SSO can add Google and GitHub", async () => {
    const { ada, domain, providerId, registered } = await connectedWorkspace();
    await verifyDomain(
      ada,
      providerId,
      domain,
      registered.domainVerificationToken ?? ""
    );
    const email = `linus@${domain}`;
    const sso = await signInThroughIdp({ email, answerAs: email, providerId });
    const ssoUser = await auth.api.getSession({
      headers: new Headers({ cookie: cookieOf(sso) }),
    });
    expect(ssoUser?.user.emailVerified).toBe(true);

    const google = await signInWith("google", {
      id: socialId(),
      email,
      verified: true,
    });
    const github = await signInWith("github", {
      id: socialId(),
      email,
      verified: true,
    });
    expect(google.userId).toBe(ssoUser?.user.id ?? "");
    expect(github.userId).toBe(ssoUser?.user.id ?? "");
    expect(await usersWithEmail(email)).toHaveLength(1);
  });

  test("signing in again the same way doesn't add anything", async () => {
    const email = `margaret-${crypto.randomUUID()}@example.com`;
    const profile = { id: socialId(), email, verified: true };
    const first = await signInWith("github", profile);
    const again = await signInWith("github", profile);
    expect(again.userId).toBe(first.userId);
    expect(await providersOf(first.userId ?? "")).toEqual(["github"]);
  });

  test("signing in with Google takes over a password sign-up", async () => {
    // Whoever made the password account may not own the address. Google says
    // who does, so they get the account and the password's access ends.
    const someone = await signUp("Someone");
    const google = await signInWith("google", {
      id: socialId(),
      email: someone.email,
      verified: true,
    });
    expect(google.userId).toBe(someone.id);
    expect(google.location).toBe(`${WEB}/done`);
    expect(await usersWithEmail(someone.email)).toHaveLength(1);
    expect(await providersOf(someone.id)).toEqual(["google"]);
    expect(await auth.api.getSession({ headers: someone.headers })).toBeNull();
    const password = await auth.api.signInEmail({
      body: { email: someone.email, password: "password1234" },
      asResponse: true,
    });
    expect(password.status).toBe(401);
  });

  test("an email GitHub hasn't verified can't take over a password sign-up", async () => {
    const someone = await signUp("Someone");
    const github = await signInWith("github", {
      id: socialId(),
      email: someone.email,
      verified: false,
    });
    expect(github.userId).toBeNull();
    expect(github.location).toContain("error=account_not_linked");
    expect(await providersOf(someone.id)).toEqual(["credential"]);
    expect(
      await auth.api.getSession({ headers: someone.headers })
    ).not.toBeNull();
  });

  test("an email GitHub hasn't verified doesn't join an existing user", async () => {
    const email = `alan-${crypto.randomUUID()}@example.com`;
    const google = await signInWith("google", {
      id: socialId(),
      email,
      verified: true,
    });
    const github = await signInWith("github", {
      id: socialId(),
      email,
      verified: false,
    });
    expect(github.userId).toBeNull();
    expect(github.location).toContain("error=account_not_linked");
    expect(await providersOf(google.userId ?? "")).toEqual(["google"]);
  });
});

const LINK = /https?:\/\/\S+/u;

describe("throwaway email addresses", () => {
  test("are known by their domain, and its subdomains", () => {
    expect(isThrowawayEmail("ada@mailinator.com")).toBe(true);
    expect(isThrowawayEmail(" Ada@Inbox.MAILINATOR.com ")).toBe(true);
    expect(isThrowawayEmail("ada@guerrillamail.com")).toBe(true);
    expect(isThrowawayEmail("ada@gmail.com")).toBe(false);
    expect(isThrowawayEmail("ada@acme.test")).toBe(false);
    expect(isThrowawayEmail("not an email")).toBe(false);
  });
});

describe("email codes", () => {
  const inbox = createMemoryMailer();
  const production = createAuth(
    { ...BASE_CONFIG, NODE_ENV: "production" },
    db,
    inbox
  );

  const post = (path: string, body: Record<string, string>) =>
    production.handler(
      new Request(`${SERVER}/api/auth${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: WEB },
        body: JSON.stringify(body),
      })
    );

  /** Asks for a code and reads it from the email. */
  async function codeFor(email: string) {
    const sent = await production.api.sendVerificationOTP({
      body: { email, type: "sign-in" },
    });
    expect(sent.success).toBe(true);
    const message = inbox.sent.at(-1);
    expect(message?.to).toBe(email);
    return message?.subject.split(" ")[0] ?? "";
  }

  test("a new email makes an account, and the next code signs in to it", async () => {
    const email = `ada-${crypto.randomUUID()}@example.com`;
    const first = await production.api.signInEmailOTP({
      body: { email, otp: await codeFor(email) },
    });
    expect(first.user.emailVerified).toBe(true);
    expect(first.user.name).toBe(email.split("@")[0] ?? "");
    const again = await production.api.signInEmailOTP({
      body: { email, otp: await codeFor(email) },
    });
    expect(again.user.id).toBe(first.user.id);
    expect(await usersWithEmail(email)).toHaveLength(1);
  });

  test("a code signs in to a password account and ends its old access", async () => {
    const someone = await signUp("Someone");
    const signedIn = await production.api.signInEmailOTP({
      body: { email: someone.email, otp: await codeFor(someone.email) },
    });
    expect(signedIn.user.id).toBe(someone.id);
    expect(await providersOf(someone.id)).toEqual([]);
    expect(await auth.api.getSession({ headers: someone.headers })).toBeNull();
  });

  test("a wrong or used code is refused", async () => {
    const email = `ada-${crypto.randomUUID()}@example.com`;
    const otp = await codeFor(email);
    const wrong = otp === "000000" ? "111111" : "000000";
    const signIn = (code: string) =>
      statusOf(production.api.signInEmailOTP({ body: { email, otp: code } }));
    expect(await signIn(wrong)).toBe("BAD_REQUEST");
    expect(await usersWithEmail(email)).toHaveLength(0);
    await production.api.signInEmailOTP({ body: { email, otp } });
    expect(await signIn(otp)).toBe("BAD_REQUEST");
  });

  test("the email's link fills in the code, after the #", async () => {
    const email = `ada-${crypto.randomUUID()}@example.com`;
    const otp = await codeFor(email);
    const text = inbox.sent.at(-1)?.text ?? "";
    const link = new URL(text.match(LINK)?.[0] ?? "");
    expect(`${link.origin}${link.pathname}`).toBe(`${WEB}/login`);
    expect(link.search).toBe("");
    const fragment = new URLSearchParams(link.hash.slice(1));
    expect(fragment.get("email")).toBe(email);
    expect(fragment.get("code")).toBe(otp);
  });

  test("a throwaway address can't sign up, unless a workspace invited it", async () => {
    const throwaway = `ada-${crypto.randomUUID()}@mailinator.com`;
    const count = inbox.sent.length;
    const ask = () =>
      statusOf(
        production.api.sendVerificationOTP({
          body: { email: throwaway, type: "sign-in" },
        })
      );
    expect(await ask()).toBe("FORBIDDEN");
    expect(inbox.sent).toHaveLength(count);

    const owner = await signUp("Owner");
    const workspace = await workspaceOf(owner);
    await auth.api.createInvitation({
      headers: owner.headers,
      body: {
        email: throwaway,
        role: "member",
        organizationId: workspace?.id ?? "",
      },
    });
    const invited = await production.api.signInEmailOTP({
      body: { email: throwaway, otp: await codeFor(throwaway) },
    });
    expect(invited.user.email).toBe(throwaway);
  });

  test("GitHub can't sign up a throwaway address either", async () => {
    const email = `ada-${crypto.randomUUID()}@mailinator.com`;
    const github = await signInWith("github", {
      id: socialId(),
      email,
      verified: true,
    });
    expect(github.userId).toBeNull();
    expect(github.location).toContain("error=THROWAWAY_EMAIL");
    expect(await usersWithEmail(email)).toHaveLength(0);
  });

  test("codes only sign in, and not at all when they're off", async () => {
    const email = "ada@example.com";
    const count = inbox.sent.length;
    const reset = await post("/email-otp/request-password-reset", { email });
    expect(reset.status).toBe(404);
    const verify = await post("/email-otp/send-verification-otp", {
      email,
      type: "forget-password",
    });
    expect(verify.status).toBe(400);
    expect(inbox.sent).toHaveLength(count);

    const off = createAuth({ ...BASE_CONFIG, AUTH_EMAIL: false }, db, inbox);
    expect(
      await statusOf(
        off.api.sendVerificationOTP({ body: { email, type: "sign-in" } })
      )
    ).toBe("NOT_FOUND");
    expect(inbox.sent).toHaveLength(count);
  });
});

describe("workspace sign-in rules", () => {
  const methodsOf = async (userId: string) =>
    (
      await db
        .select({ method: sessionTable.signInMethod })
        .from(sessionTable)
        .where(eq(sessionTable.userId, userId))
    ).map((row) => row.method);

  test("each session records how it signed in", async () => {
    const someone = await signUp("Someone");
    expect(await methodsOf(someone.id)).toEqual(["password"]);
    const google = await signInWith("google", {
      id: socialId(),
      email: someone.email,
      verified: true,
    });
    expect(google.userId).toBe(someone.id);
    // Google's sign-in ended the password's session (see dropUnprovenAccess).
    expect(await methodsOf(someone.id)).toEqual(["google"]);
  });

  test("Better Auth's workspace routes follow them too", async () => {
    const owner = await signUp("Owner");
    const workspace = await workspaceOf(owner);
    const organizationId = workspace?.id ?? "";
    const full = () =>
      statusOf(
        auth.api.getFullOrganization({
          headers: owner.headers,
          query: { organizationId },
        })
      );
    expect(await full()).toBe("ok");
    await db
      .insert(workspaceSecurity)
      .values({ workspaceId: organizationId, allowedMethods: ["google"] });
    expect(await full()).toBe("FORBIDDEN");
    expect(
      await statusOf(
        auth.api.createInvitation({
          headers: owner.headers,
          body: { email: "x@example.com", role: "member", organizationId },
        })
      )
    ).toBe("FORBIDDEN");
    // Listing workspaces and leaving still work, so they can sign in again.
    expect(
      await statusOf(auth.api.listOrganizations({ headers: owner.headers }))
    ).toBe("ok");
  });
});

describe("passkeys", () => {
  const get = (instance: typeof auth, path: string, headers?: Headers) =>
    instance.handler(
      new Request(`${SERVER}/api/auth${path}`, {
        headers: headers ?? new Headers({ origin: WEB }),
      })
    );

  test("are added only when signed in, and can't sign anyone up", async () => {
    expect((await get(auth, "/passkey/generate-register-options")).status).toBe(
      401
    );
    const someone = await signUp("Someone");
    const list = await get(
      auth,
      "/passkey/list-user-passkeys",
      someone.headers
    );
    expect(list.status).toBe(200);
    expect(await list.json()).toEqual([]);
    const options = await get(
      auth,
      "/passkey/generate-register-options",
      someone.headers
    );
    expect(options.status).toBe(200);
    const body = z
      .object({ rp: z.object({ id: z.string(), name: z.string() }) })
      .parse(await options.json());
    // Tied to the web app, where the browser makes and uses them.
    expect(body.rp).toEqual({ id: new URL(WEB).hostname, name: "track0" });
  });

  test("are off with AUTH_PASSKEY=false", async () => {
    const off = createAuth(
      { ...BASE_CONFIG, AUTH_PASSKEY: false },
      db,
      createMemoryMailer()
    );
    const someone = await signUp("Someone");
    expect(
      (await get(off, "/passkey/list-user-passkeys", someone.headers)).status
    ).toBe(404);
    expect(signInMethods({ AUTH_PASSKEY: false }).passkey).toBe(false);
  });
});

describe("sign-in methods", () => {
  const PRODUCTION_WITH_GOOGLE = {
    ...BASE_CONFIG,
    NODE_ENV: "production",
    AUTH_GOOGLE: true,
    GOOGLE_CLIENT_ID: "google-test-client",
    GOOGLE_CLIENT_SECRET: "google-test-secret",
  };

  test("email and password works in development only", () => {
    expect(signInMethods({})).toEqual({
      emailCode: true,
      emailPassword: true,
      github: false,
      google: false,
      passkey: true,
      sso: true,
    });
    expect(signInMethods({ NODE_ENV: "development" }).emailPassword).toBe(true);
    expect(signInMethods(PRODUCTION_WITH_GOOGLE)).toEqual({
      emailCode: false,
      emailPassword: false,
      github: false,
      google: true,
      passkey: true,
      sso: true,
    });
  });

  test("email codes need a way to send them in production", () => {
    const production = { NODE_ENV: "production" };
    expect(signInMethods(production, true).emailCode).toBe(true);
    expect(signInMethods(PRODUCTION_WITH_GOOGLE, true).emailCode).toBe(true);
    expect(
      signInMethods({ ...PRODUCTION_WITH_GOOGLE, AUTH_EMAIL: false }, true)
        .emailCode
    ).toBe(false);
    expect(() =>
      signInMethods({ ...production, AUTH_EMAIL: false }, true)
    ).toThrow("AUTH_GOOGLE or AUTH_GITHUB");
  });

  test("a method that's on without its keys, or no way in, stops the server", () => {
    expect(() => signInMethods({ AUTH_GOOGLE: true })).toThrow(
      "GOOGLE_CLIENT_ID"
    );
    expect(() =>
      signInMethods({ AUTH_GITHUB: true, GITHUB_CLIENT_ID: "only-the-id" })
    ).toThrow("GITHUB_CLIENT_SECRET");
    // In production, SSO alone can't sign up the first person.
    expect(() => signInMethods({ NODE_ENV: "production" })).toThrow(
      "AUTH_GOOGLE or AUTH_GITHUB"
    );
  });

  test("in production, email sign-up and sign-in are refused, not only hidden", async () => {
    const email = `ada-${crypto.randomUUID()}@example.com`;
    // An account made in development can't sign in with its password once
    // the server runs in production.
    await auth.api.signUpEmail({
      body: { name: "Ada", email, password: "password1234" },
    });
    const production = createAuth(
      { ...PRODUCTION_WITH_GOOGLE, AUTH_SSO: false },
      db,
      createMemoryMailer()
    );
    expect(
      await statusOf(
        production.api.signInEmail({
          body: { email, password: "password1234" },
        })
      )
    ).toBe("BAD_REQUEST");
    expect(
      await statusOf(
        production.api.signUpEmail({
          body: {
            name: "Eve",
            email: `eve-${crypto.randomUUID()}@example.com`,
            password: "password1234",
          },
        })
      )
    ).toBe("BAD_REQUEST");
    expect(
      await statusOf(
        production.api.signInSSO({
          body: { email: "eve@example.com", callbackURL: `${WEB}/done` },
        })
      )
    ).toBe("NOT_FOUND");
    const github = await production.handler(
      new Request(`${SERVER}/api/auth/sign-in/social`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: WEB },
        body: JSON.stringify({ provider: "github", callbackURL: `${WEB}/x` }),
      })
    );
    expect(github.status).toBeGreaterThanOrEqual(400);
    const google = await production.handler(
      new Request(`${SERVER}/api/auth/sign-in/social`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: WEB },
        body: JSON.stringify({ provider: "google", callbackURL: `${WEB}/x` }),
      })
    );
    expect(google.status).toBe(200);
  });
});
