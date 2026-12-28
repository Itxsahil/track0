import { ORPCError } from "@orpc/server";
import type { WorkspaceSignInMethod } from "@track0/auth/sign-in-method";
import {
  isSignInMethodAllowed,
  SIGN_IN_METHOD_NOT_ALLOWED,
  WORKSPACE_SIGN_IN_METHODS,
} from "@track0/auth/sign-in-method";
import { isThrowawayEmail } from "@track0/auth/throwaway-email";
import { member, organization, ssoProvider } from "@track0/db/schema/auth";
import { workspaceSecurity } from "@track0/db/schema/tracker";
import { and, asc, eq, notExists, sql } from "drizzle-orm";

import type { Executor } from "./workspaces";

export interface WorkspaceSecurity {
  /** The ways in this workspace allows, or null for every one. */
  allowedMethods: WorkspaceSignInMethod[] | null;
  approvedDomains: string[];
}

const isWorkspaceMethod = (value: string): value is WorkspaceSignInMethod =>
  WORKSPACE_SIGN_IN_METHODS.some((method) => method === value);

/** A workspace's sign-in rules (the defaults when it has none saved). */
export async function getWorkspaceSecurity(
  db: Executor,
  workspaceId: string
): Promise<WorkspaceSecurity> {
  const [row] = await db
    .select({
      allowedMethods: workspaceSecurity.allowedMethods,
      approvedDomains: workspaceSecurity.approvedDomains,
    })
    .from(workspaceSecurity)
    .where(eq(workspaceSecurity.workspaceId, workspaceId))
    .limit(1);
  return {
    allowedMethods: row?.allowedMethods?.filter(isWorkspaceMethod) ?? null,
    approvedDomains: row?.approvedDomains ?? [],
  };
}

const DOMAIN =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/u;

/**
 * Email providers anyone can sign up to. Approving one would let anyone
 * join, so they can't be approved (throwaway services can't either).
 */
const PUBLIC_EMAIL_DOMAINS = new Set([
  "126.com",
  "163.com",
  "aol.com",
  "fastmail.com",
  "gmail.com",
  "gmx.com",
  "gmx.de",
  "googlemail.com",
  "hey.com",
  "hotmail.com",
  "icloud.com",
  "live.com",
  "mac.com",
  "mail.com",
  "me.com",
  "msn.com",
  "outlook.com",
  "pm.me",
  "proton.me",
  "protonmail.com",
  "qq.com",
  "tuta.io",
  "tutanota.com",
  "web.de",
  "yahoo.com",
  "yandex.com",
  "yandex.ru",
  "ymail.com",
  "zoho.com",
]);

const LEADING_AT = /^@/u;

/** "acme.com" from "@Acme.com " and the like. */
export function normalizeDomain(input: string) {
  return input.trim().toLowerCase().replace(LEADING_AT, "");
}

/** The domain of an email address, lowercased. */
export function domainOf(email: string) {
  return email.trim().toLowerCase().split("@").at(-1) ?? "";
}

/**
 * The domains a workspace has shown it owns: the one the person approving
 * has a verified email at, and those it verified for SSO with a DNS record.
 */
async function ownedDomains(
  db: Executor,
  workspaceId: string,
  actor: { email: string; emailVerified: boolean }
) {
  const providers = await db
    .select({ domain: ssoProvider.domain })
    .from(ssoProvider)
    .where(
      and(
        eq(ssoProvider.organizationId, workspaceId),
        eq(ssoProvider.domainVerified, true)
      )
    );
  const owned = new Set(
    providers.flatMap((row) => row.domain.split(",").map(normalizeDomain))
  );
  if (actor.emailVerified) {
    owned.add(domainOf(actor.email));
  }
  return owned;
}

const badRequest = (message: string) =>
  new ORPCError("BAD_REQUEST", { message });

/**
 * Saves a workspace's sign-in rules. The person saving can't leave out
 * the way they signed in this time (they'd lose access at once), and can
 * only approve a domain the workspace has shown it owns.
 */
export async function updateWorkspaceSecurity(
  db: Executor,
  input: {
    workspaceId: string;
    allowedMethods: WorkspaceSignInMethod[] | null;
    approvedDomains: string[];
    actor: {
      email: string;
      emailVerified: boolean;
      signInMethod: string | null | undefined;
    };
  }
) {
  const allowedMethods = input.allowedMethods
    ? WORKSPACE_SIGN_IN_METHODS.filter((method) =>
        input.allowedMethods?.includes(method)
      )
    : null;
  if (allowedMethods?.length === 0) {
    throw badRequest("Allow at least one way to sign in");
  }
  if (!isSignInMethodAllowed(allowedMethods, input.actor.signInMethod)) {
    throw badRequest(
      "Keep the way you signed in this time, or you'd lose access to the workspace yourself"
    );
  }

  const before = await getWorkspaceSecurity(db, input.workspaceId);
  const approvedDomains = [
    ...new Set(input.approvedDomains.map(normalizeDomain)),
  ].sort();
  const added = approvedDomains.filter(
    (domain) => !before.approvedDomains.includes(domain)
  );
  const owned = added.length
    ? await ownedDomains(db, input.workspaceId, input.actor)
    : new Set<string>();
  for (const domain of added) {
    if (!DOMAIN.test(domain)) {
      throw badRequest(`“${domain}” isn't a domain, such as acme.com`);
    }
    if (
      PUBLIC_EMAIL_DOMAINS.has(domain) ||
      isThrowawayEmail(`someone@${domain}`)
    ) {
      throw badRequest(
        `Anyone can get an address at ${domain}, so it can't be approved`
      );
    }
    if (!owned.has(domain)) {
      throw badRequest(
        `Approve ${domain} with an email address there, or verify it in Settings → SSO first`
      );
    }
  }

  await db
    .insert(workspaceSecurity)
    .values({ workspaceId: input.workspaceId, allowedMethods, approvedDomains })
    .onConflictDoUpdate({
      target: workspaceSecurity.workspaceId,
      set: { allowedMethods, approvedDomains, updatedAt: new Date() },
    });
  return {
    allowedMethods,
    approvedDomains,
    added,
    removed: before.approvedDomains.filter(
      (domain) => !approvedDomains.includes(domain)
    ),
  };
}

/**
 * Workspaces someone may join without an invitation: their verified
 * email's domain is approved there, and they aren't a member yet.
 */
export async function joinableWorkspaces(
  db: Executor,
  person: { id: string; email: string; emailVerified: boolean }
) {
  const domain = domainOf(person.email);
  if (!(person.emailVerified && domain)) {
    return [];
  }
  return await db
    .select({
      id: organization.id,
      name: organization.name,
      slug: organization.slug,
    })
    .from(workspaceSecurity)
    .innerJoin(organization, eq(organization.id, workspaceSecurity.workspaceId))
    .where(
      and(
        sql`${domain} = any(${workspaceSecurity.approvedDomains})`,
        notExists(
          db
            .select({ id: member.id })
            .from(member)
            .where(
              and(
                eq(member.organizationId, workspaceSecurity.workspaceId),
                eq(member.userId, person.id)
              )
            )
        )
      )
    )
    .orderBy(asc(organization.name));
}

/**
 * Joins a workspace as a member through its approved domains. Refused
 * when the domain isn't approved there, or when this sign-in isn't one the
 * workspace allows (the person would only be asked to sign in again).
 */
export async function joinByDomain(
  db: Executor,
  input: {
    workspaceId: string;
    person: { id: string; email: string; emailVerified: boolean };
    signInMethod: string | null | undefined;
  }
) {
  const joinable = await joinableWorkspaces(db, input.person);
  const workspace = joinable.find((entry) => entry.id === input.workspaceId);
  if (!workspace) {
    throw new ORPCError("NOT_FOUND", { message: "Workspace not found" });
  }
  const { allowedMethods } = await getWorkspaceSecurity(db, workspace.id);
  if (!isSignInMethodAllowed(allowedMethods, input.signInMethod)) {
    throw new ORPCError("FORBIDDEN", {
      message: "This workspace asks you to sign in another way",
      data: { reason: SIGN_IN_METHOD_NOT_ALLOWED, allowed: allowedMethods },
    });
  }
  await db.insert(member).values({
    id: crypto.randomUUID(),
    organizationId: workspace.id,
    userId: input.person.id,
    role: "member",
    createdAt: new Date(),
  });
  return workspace;
}
