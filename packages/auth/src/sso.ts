import type { SSOOptions } from "@better-auth/sso";
import type { Database } from "@track0/db";
import { recordAudit } from "@track0/db/audit";
import { member, ssoProvider, user } from "@track0/db/schema/auth";
import type { BetterAuthPlugin } from "better-auth";
import {
  APIError,
  createAuthMiddleware,
  getSessionFromCtx,
} from "better-auth/api";
import { and, eq } from "drizzle-orm";

import { CLIENT_IP_HEADER } from "./audit";

/**
 * Prefix of the DNS TXT record that proves a workspace owns an email
 * domain: `_track0-sso-<providerId>.<domain>`.
 */
export const SSO_TOKEN_PREFIX = "track0-sso";

/** Lowercase letters, digits and dashes; it ends up in URLs and DNS. */
const PROVIDER_ID = /^[a-z0-9][a-z0-9-]{2,39}$/u;
const DOMAIN =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/u;

type AuthContext = Parameters<Parameters<typeof createAuthMiddleware>[0]>[0];

const text = (value: unknown) => (typeof value === "string" ? value : null);
const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object"
    ? Object.fromEntries(Object.entries(value))
    : {};

/** "acme.com, Acme.io" → ["acme.com", "acme.io"]. */
export function parseDomains(value: string): string[] {
  return [
    ...new Set(
      value
        .split(",")
        .map((entry) => entry.trim().toLowerCase())
        .filter(Boolean)
    ),
  ];
}

/** True when an email domain belongs to one of a provider's domains. */
export function domainMatches(search: string, domains: string[]) {
  const value = search.toLowerCase();
  return domains.some(
    (domain) => value === domain || value.endsWith(`.${domain}`)
  );
}

/** True when two domain lists share a domain, or one's subdomain. */
function domainsOverlap(left: string[], right: string[]) {
  return (
    left.some((domain) => domainMatches(domain, right)) ||
    right.some((domain) => domainMatches(domain, left))
  );
}

function assertDomains(value: string) {
  const domains = parseDomains(value);
  if (domains.length === 0 || !domains.every((domain) => DOMAIN.test(domain))) {
    throw new APIError("BAD_REQUEST", {
      message:
        "Enter the email domain your people sign in with, such as acme.com",
    });
  }
  return domains;
}

async function providerById(db: Database, providerId: string) {
  const [row] = await db
    .select()
    .from(ssoProvider)
    .where(eq(ssoProvider.providerId, providerId))
    .limit(1);
  return row ?? null;
}

/**
 * Refuses a domain that another workspace has already verified: sign-in by
 * email has to lead to exactly one workspace.
 */
async function assertDomainFree(
  db: Database,
  domains: string[],
  workspaceId: string | null,
  exceptProviderId?: string
) {
  const verified = await db
    .select({
      providerId: ssoProvider.providerId,
      domain: ssoProvider.domain,
      organizationId: ssoProvider.organizationId,
    })
    .from(ssoProvider)
    .where(eq(ssoProvider.domainVerified, true));
  const taken = verified.find(
    (row) =>
      row.providerId !== exceptProviderId &&
      row.organizationId !== workspaceId &&
      domainsOverlap(domains, parseDomains(row.domain))
  );
  if (taken) {
    throw new APIError("CONFLICT", {
      message: "Another workspace has already verified that domain",
    });
  }
}

/** The provider type, from the stored or submitted config. */
const typeOf = (row: { samlConfig: unknown }) =>
  row.samlConfig ? "saml" : "oidc";

/**
 * Refuses an identity whose email is outside the connection's verified
 * domains. Otherwise one workspace's identity provider could create or
 * claim an account for someone at another company (or a gmail.com
 * address) before that person ever signs up.
 */
export const ssoResolveUser: NonNullable<SSOOptions["resolveUser"]> = async (
  input,
  { database }
) => {
  const provider = await database.findOne<{
    domain: string;
    domainVerified: boolean | null;
  }>({
    model: "ssoProvider",
    where: [{ field: "providerId", value: input.providerId }],
  });
  const [, emailDomain] = input.providerUser.email.toLowerCase().split("@");
  if (
    !(
      provider?.domainVerified &&
      emailDomain &&
      domainMatches(emailDomain, parseDomains(provider.domain))
    )
  ) {
    return {
      action: "reject",
      code: "email_domain_mismatch",
      message:
        "Your identity provider signed you in with an email outside this workspace's verified domains",
    };
  }
  // The workspace proved it owns the domain, so its identity provider
  // speaks for these addresses: sign an existing account in rather than
  // refusing it (someone who signed up with a password before SSO).
  const existing = await database.findOne<{ id: string }>({
    model: "user",
    where: [{ field: "email", value: input.providerUser.email.toLowerCase() }],
  });
  return existing
    ? { action: "link", userId: existing.id, profile: "preserve" }
    : { action: "continue" };
};

type ProviderRow = typeof ssoProvider.$inferSelect;

/** The audit entry for a change to a connection, or null for none. */
function describeChange(
  path: string,
  body: Record<string, unknown>,
  before: ProviderRow | undefined,
  row: ProviderRow
): { action: string; data?: Record<string, unknown> } | null {
  switch (path) {
    case "/sso/register":
      return { action: "sso.provider_added", data: { type: typeOf(row) } };
    case "/sso/update-provider":
      return {
        action: "sso.provider_changed",
        data: {
          changed: ["issuer", "domain", "oidcConfig", "samlConfig"].filter(
            (key) => key in body
          ),
          ...(before && before.domain !== row.domain
            ? { from: before.domain, to: row.domain }
            : {}),
        },
      };
    case "/sso/delete-provider":
      return { action: "sso.provider_removed", data: { type: typeOf(row) } };
    case "/sso/verify-domain":
      return row.domainVerified ? { action: "sso.domain_verified" } : null;
    default:
      return null;
  }
}

/** Members SSO is adding during a sign-in, by user id. */
const pendingJoins = new Map<
  string,
  { at: number; role: string; workspaceId: string }
>();
/** A sign-in finishes well within this; older entries are stale. */
const PENDING_JOIN_TTL_MS = 60_000;

/**
 * Remembers who SSO is about to add to a workspace, so the audit log can
 * say so once the sign-in has finished. New people join as members.
 */
export const ssoGetRole: NonNullable<
  NonNullable<SSOOptions["organizationProvisioning"]>["getRole"]
> = ({ user: joining, provider }) => {
  if (provider.organizationId) {
    pendingJoins.set(joining.id, {
      at: Date.now(),
      workspaceId: provider.organizationId,
      role: "member",
    });
  }
  return Promise.resolve("member");
};

/** Provider rows read before a change, for the audit entry after it. */
const providersBefore = new Map<string, ProviderRow>();

const SIGN_IN_PATHS = ["/sso/callback", "/sso/saml2/sp/acs", "/callback/"];

/**
 * track0's rules on top of Better Auth's SSO plugin. Add it after `sso()`
 * so its after-hooks see the plugin's own work.
 *
 * - Every provider belongs to a workspace, and only its owners and admins
 *   manage it (the plugin checks the role).
 * - A domain verified by one workspace can't be claimed by another.
 * - Signing in with a work email goes to the provider that verified that
 *   email's domain, never to an unverified one.
 * - Provider changes and SSO joins go to the audit log.
 */
export function ssoPolicy(db: Database): BetterAuthPlugin {
  const actorOf = async (ctx: AuthContext) => {
    const session =
      ctx.context.session ??
      ctx.context.newSession ??
      (await getSessionFromCtx(ctx));
    return session ? { id: session.user.id, name: session.user.name } : null;
  };
  const requestOf = (ctx: AuthContext) => {
    const headers = ctx.request?.headers ?? ctx.headers;
    return {
      ip: headers?.get(CLIENT_IP_HEADER) ?? null,
      userAgent: headers?.get("user-agent") ?? null,
    };
  };

  const beforeRegister = createAuthMiddleware(async (ctx: AuthContext) => {
    const body = record(ctx.body);
    const workspaceId = text(body.organizationId);
    if (!workspaceId) {
      throw new APIError("BAD_REQUEST", {
        message: "An SSO connection has to belong to a workspace",
      });
    }
    const providerId = text(body.providerId) ?? "";
    if (!PROVIDER_ID.test(providerId)) {
      throw new APIError("BAD_REQUEST", {
        message:
          "The connection id must be 3 to 40 lowercase letters, digits or dashes",
      });
    }
    const domains = assertDomains(text(body.domain) ?? "");
    await assertDomainFree(db, domains, workspaceId);
  });

  const beforeUpdate = createAuthMiddleware(async (ctx: AuthContext) => {
    const body = record(ctx.body);
    const providerId = text(body.providerId);
    const existing = providerId ? await providerById(db, providerId) : null;
    if (!existing) {
      return;
    }
    providersBefore.set(existing.providerId, existing);
    const domain = text(body.domain);
    if (domain !== null && domain !== existing.domain) {
      await assertDomainFree(
        db,
        assertDomains(domain),
        existing.organizationId,
        existing.providerId
      );
    }
  });

  const beforeVerify = createAuthMiddleware(async (ctx: AuthContext) => {
    const providerId = text(record(ctx.body).providerId);
    const existing = providerId ? await providerById(db, providerId) : null;
    if (!existing) {
      return;
    }
    await assertDomainFree(
      db,
      parseDomains(existing.domain),
      existing.organizationId,
      existing.providerId
    );
  });

  const beforeDelete = createAuthMiddleware(async (ctx: AuthContext) => {
    const providerId = text(record(ctx.body).providerId);
    const existing = providerId ? await providerById(db, providerId) : null;
    if (existing) {
      providersBefore.set(existing.providerId, existing);
    }
  });

  // Sign-in by email picks the provider that verified the email's domain.
  // Without this the plugin takes the first provider for the domain, which
  // could be another workspace's unverified one.
  const beforeSignIn = createAuthMiddleware(async (ctx: AuthContext) => {
    const body = record(ctx.body);
    const email = text(body.email);
    if (
      !email ||
      text(body.providerId) ||
      text(body.organizationSlug) ||
      text(body.domain)
    ) {
      return;
    }
    const emailDomain = email.trim().toLowerCase().split("@")[1] ?? "";
    const verified = await db
      .select({
        providerId: ssoProvider.providerId,
        domain: ssoProvider.domain,
      })
      .from(ssoProvider)
      .where(eq(ssoProvider.domainVerified, true));
    const matches = verified.filter((row) =>
      domainMatches(emailDomain, parseDomains(row.domain))
    );
    const [match] = matches;
    if (!match || matches.length > 1) {
      throw new APIError("NOT_FOUND", {
        message: "Single sign-on isn't set up for that email's domain",
      });
    }
    return { context: { body: { ...body, providerId: match.providerId } } };
  });

  const afterChange = createAuthMiddleware(async (ctx: AuthContext) => {
    const { returned } = ctx.context;
    const body = record(ctx.body);
    const providerId = text(body.providerId);
    if (!providerId) {
      return;
    }
    const before = providersBefore.get(providerId);
    providersBefore.delete(providerId);
    const failed =
      returned instanceof Error ||
      (returned instanceof Response && !returned.ok);
    if (failed) {
      return;
    }
    const after =
      ctx.path === "/sso/delete-provider"
        ? null
        : await providerById(db, providerId);
    const row = after ?? before;
    const change = row ? describeChange(ctx.path, body, before, row) : null;
    const actor = await actorOf(ctx);
    if (!(actor && change && row?.organizationId)) {
      return;
    }
    await recordAudit(db, {
      ...change,
      workspaceId: row.organizationId,
      actor,
      target: { type: "sso_provider", id: row.providerId, name: row.domain },
      request: requestOf(ctx),
    });
  });

  const afterSignIn = createAuthMiddleware(async (ctx: AuthContext) => {
    const signedIn = ctx.context.newSession?.user;
    const joined = signedIn ? pendingJoins.get(signedIn.id) : undefined;
    if (!(signedIn && joined)) {
      return;
    }
    pendingJoins.delete(signedIn.id);
    if (Date.now() - joined.at > PENDING_JOIN_TTL_MS) {
      return;
    }
    // Only record a membership that really exists now.
    const [row] = await db
      .select({ name: user.name, email: user.email })
      .from(member)
      .innerJoin(user, eq(user.id, member.userId))
      .where(
        and(
          eq(member.userId, signedIn.id),
          eq(member.organizationId, joined.workspaceId)
        )
      )
      .limit(1);
    if (!row) {
      return;
    }
    await recordAudit(db, {
      workspaceId: joined.workspaceId,
      actor: { id: signedIn.id, name: signedIn.name },
      action: "member.joined",
      target: {
        type: "member",
        id: signedIn.id,
        name: `${row.name} (${row.email})`,
      },
      data: { role: joined.role, via: "sso" },
      request: requestOf(ctx),
    });
  });

  const at =
    (path: string) =>
    (ctx: { path?: string }): boolean =>
      ctx.path === path;

  return {
    id: "track0-sso-policy",
    hooks: {
      before: [
        { matcher: at("/sso/register"), handler: beforeRegister },
        { matcher: at("/sso/update-provider"), handler: beforeUpdate },
        { matcher: at("/sso/verify-domain"), handler: beforeVerify },
        { matcher: at("/sso/delete-provider"), handler: beforeDelete },
        { matcher: at("/sign-in/sso"), handler: beforeSignIn },
      ],
      after: [
        {
          matcher: (ctx) =>
            [
              "/sso/register",
              "/sso/update-provider",
              "/sso/delete-provider",
              "/sso/verify-domain",
            ].includes(ctx.path ?? ""),
          handler: afterChange,
        },
        {
          matcher: (ctx) =>
            SIGN_IN_PATHS.some((path) => ctx.path?.startsWith(path)),
          handler: afterSignIn,
        },
      ],
    },
  };
}
