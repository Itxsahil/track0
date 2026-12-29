import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { call, ORPCError } from "@orpc/server";
import { signInMethodOf } from "@track0/auth/sign-in-method";
import { user } from "@track0/db/schema/auth";
import { eq } from "drizzle-orm";

import { appRouter } from "../src/routers/index";
import { blockedWorkspaces } from "../src/zero";
import {
  addMember,
  contextFor,
  createUser,
  createWorkspace,
  db,
  migrateFresh,
  truncateAll,
} from "./helpers";

beforeAll(migrateFresh);
beforeEach(truncateAll);

/** A user with a verified email at this domain. */
async function personAt(domain: string, name = "Ada") {
  const created = await createUser(name);
  const [updated] = await db
    .update(user)
    .set({
      email: `${name.toLowerCase()}-${crypto.randomUUID().slice(0, 8)}@${domain}`,
      emailVerified: true,
    })
    .where(eq(user.id, created.id))
    .returning();
  if (!updated) {
    throw new Error("No user");
  }
  return updated;
}

async function errorOf(promise: Promise<unknown>) {
  try {
    await promise;
    return null;
  } catch (error) {
    if (error instanceof ORPCError) {
      return { code: error.code, message: error.message, data: error.data };
    }
    throw error;
  }
}

describe("sign-in methods", () => {
  test("are named from the route that signed in", () => {
    expect(signInMethodOf("/sign-in/email-otp")).toBe("email-code");
    expect(signInMethodOf("/callback/:id", { id: "google" })).toBe("google");
    expect(signInMethodOf("/callback/github")).toBe("github");
    expect(signInMethodOf("/passkey/verify-authentication")).toBe("passkey");
    expect(signInMethodOf("/sso/saml2/sp/acs/:providerId")).toBe("sso");
    expect(signInMethodOf("/sso/callback/:providerId")).toBe("sso");
    // There are no passwords to sign in with.
    expect(signInMethodOf("/sign-in/email")).toBeNull();
    expect(signInMethodOf("/callback/:id", { id: "twitter" })).toBeNull();
    expect(signInMethodOf(undefined)).toBeNull();
  });
});

describe("allowed sign-in methods", () => {
  async function setup() {
    const owner = await personAt("acme.test", "Owner");
    const workspace = await createWorkspace(owner.id);
    const member = await personAt("acme.test", "Member");
    await addMember(workspace.id, member.id);
    const W = { workspaceId: workspace.id };
    const as = (person: typeof owner, method: string | null) => ({
      context: contextFor(person, () => undefined, method),
    });
    return { owner, member, workspace, W, as };
  }

  test("every way in works until a workspace chooses some", async () => {
    const { member, W, as } = await setup();
    const access = await call(
      appRouter.workspaces.access,
      W,
      as(member, "github")
    );
    expect(access).toEqual({
      allowed: true,
      allowedMethods: null,
      signInMethod: "github",
    });
    expect(
      await call(appRouter.workspaces.members, W, as(member, null))
    ).toHaveLength(2);
  });

  test("other sign-ins are asked to sign in again, everywhere", async () => {
    const { owner, member, W, as } = await setup();
    await call(
      appRouter.workspaces.updateSecurity,
      { ...W, allowedMethods: ["google", "sso"], approvedDomains: [] },
      as(owner, "google")
    );
    const refused = await errorOf(
      call(appRouter.workspaces.members, W, as(member, "email-code"))
    );
    expect(refused?.code).toBe("FORBIDDEN");
    expect(refused?.data).toEqual({
      reason: "SIGN_IN_METHOD_NOT_ALLOWED",
      allowed: ["google", "sso"],
    });
    // A session from before methods were recorded signs in again too.
    expect(
      (await errorOf(call(appRouter.workspaces.members, W, as(member, null))))
        ?.code
    ).toBe("FORBIDDEN");
    expect(
      await call(appRouter.workspaces.access, W, as(member, "email-code"))
    ).toEqual({
      allowed: false,
      allowedMethods: ["google", "sso"],
      signInMethod: "email-code",
    });
    expect(
      await call(appRouter.workspaces.members, W, as(member, "sso"))
    ).toHaveLength(2);
    // Sync returns nothing for it, and other workspaces aren't affected.
    const other = await createWorkspace(member.id, "Other");
    expect(
      await blockedWorkspaces(db, {
        userId: member.id,
        signInMethod: "email-code",
      })
    ).toEqual([W.workspaceId]);
    expect(
      await call(
        appRouter.workspaces.access,
        { workspaceId: other.id },
        as(member, "email-code")
      )
    ).toMatchObject({ allowed: true });
  });

  test("can't leave out the way the person saving signed in", async () => {
    const { owner, member, W, as } = await setup();
    const save = (
      methods: ("google" | "sso" | "email-code")[],
      method: string
    ) =>
      errorOf(
        call(
          appRouter.workspaces.updateSecurity,
          { ...W, allowedMethods: methods, approvedDomains: [] },
          as(owner, method)
        )
      );
    expect((await save(["google"], "email-code"))?.code).toBe("BAD_REQUEST");
    expect((await save([], "google"))?.code).toBe("BAD_REQUEST");
    expect(await save(["google", "email-code"], "email-code")).toBeNull();
    // Members can't change them.
    expect(
      (
        await errorOf(
          call(
            appRouter.workspaces.updateSecurity,
            { ...W, allowedMethods: null, approvedDomains: [] },
            as(member, "email-code")
          )
        )
      )?.code
    ).toBe("FORBIDDEN");
  });
});

describe("approved email domains", () => {
  test("let people with a verified email there join without an invitation", async () => {
    const owner = await personAt("acme.test", "Owner");
    const workspace = await createWorkspace(owner.id, "Acme");
    const W = { workspaceId: workspace.id };
    const asOwner = { context: contextFor(owner, () => undefined, "google") };
    await call(
      appRouter.workspaces.updateSecurity,
      { ...W, allowedMethods: null, approvedDomains: ["@Acme.test "] },
      asOwner
    );
    expect(await call(appRouter.workspaces.security, W, asOwner)).toEqual({
      allowedMethods: null,
      approvedDomains: ["acme.test"],
    });

    const colleague = await personAt("acme.test", "Grace");
    const asColleague = {
      context: contextFor(colleague, () => undefined, "email-code"),
    };
    expect(
      await call(appRouter.workspaces.joinable, undefined, asColleague)
    ).toEqual([{ id: workspace.id, name: "Acme", slug: workspace.slug }]);
    const joined = await call(appRouter.workspaces.join, W, asColleague);
    expect(joined.id).toBe(workspace.id);
    expect(
      await call(appRouter.workspaces.members, W, asColleague)
    ).toHaveLength(2);
    expect(
      await call(appRouter.workspaces.joinable, undefined, asColleague)
    ).toEqual([]);

    // Not for an unverified address, or another domain.
    const unverified = await createUser("Mallory");
    await db
      .update(user)
      .set({ email: "mallory@acme.test" })
      .where(eq(user.id, unverified.id));
    const [stranger] = await db
      .select()
      .from(user)
      .where(eq(user.id, unverified.id));
    if (!stranger) {
      throw new Error("No user");
    }
    const asStranger = {
      context: contextFor(stranger, () => undefined, "github"),
    };
    expect(
      await call(appRouter.workspaces.joinable, undefined, asStranger)
    ).toEqual([]);
    expect(
      (await errorOf(call(appRouter.workspaces.join, W, asStranger)))?.code
    ).toBe("NOT_FOUND");
  });

  test("only domains the workspace has shown it owns, and no public providers", async () => {
    const owner = await personAt("acme.test", "Owner");
    const workspace = await createWorkspace(owner.id);
    const add = (domain: string) =>
      errorOf(
        call(
          appRouter.workspaces.updateSecurity,
          {
            workspaceId: workspace.id,
            allowedMethods: null,
            approvedDomains: [domain],
          },
          { context: contextFor(owner, () => undefined, "google") }
        )
      );
    expect((await add("gmail.com"))?.message).toContain(
      "Anyone can get an address"
    );
    expect((await add("mailinator.com"))?.message).toContain(
      "Anyone can get an address"
    );
    expect((await add("other-company.test"))?.message).toContain(
      "verify it in Settings → SSO"
    );
    expect((await add("not a domain"))?.code).toBe("BAD_REQUEST");
    expect(await add("acme.test")).toBeNull();
  });
});
