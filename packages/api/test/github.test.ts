import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { call, ORPCError } from "@orpc/server";
import { githubInstallation } from "@track0/db/schema/tracker";

import { appRouter } from "../src/routers/index";
import {
  completeGitHubInstallation,
  createInstallState,
  handleGitHubWebhook,
  identifiersIn,
  listIssuePullRequests,
  readInstallState,
  verifyWebhookSignature,
} from "../src/services/github";
import {
  createIssue,
  getIssueById,
  listIssueActivity,
} from "../src/services/issues";
import { createTeam } from "../src/services/teams";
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

const SECRET = "test-secret-that-is-long-enough-123";
const config = {
  GITHUB_APP_SLUG: "track0-test",
  GITHUB_APP_CLIENT_ID: "Iv1.client",
  GITHUB_APP_CLIENT_SECRET: "client-secret",
  GITHUB_WEBHOOK_SECRET: "hook-secret",
};
const INSTALLATION = 4242;

async function expectORPCError(promise: Promise<unknown>, code: string) {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught
  );
  expect(error).toBeInstanceOf(ORPCError);
  expect(error instanceof ORPCError ? error.code : null).toBe(code);
}

/** Stands in for GitHub: a token for any code, then the given installations. */
function fakeGitHub(installationIds: number[]) {
  return (url: string) => {
    if (url.startsWith("https://github.com/login/oauth/access_token")) {
      return Promise.resolve(Response.json({ access_token: "user-token" }));
    }
    return Promise.resolve(
      Response.json({
        installations: installationIds.map((id) => ({
          id,
          account: { login: "acme-inc" },
        })),
      })
    );
  };
}

async function setup() {
  const owner = await createUser("Owner");
  const workspace = await createWorkspace(owner.id);
  const team = await createTeam(db, {
    workspaceId: workspace.id,
    key: "ENG",
    name: "Engineering",
  });
  const issue = (title: string) =>
    createIssue(db, {
      workspaceId: workspace.id,
      teamId: team.id,
      actorId: owner.id,
      title,
    });
  const connect = () =>
    db.insert(githubInstallation).values({
      workspaceId: workspace.id,
      installationId: INSTALLATION,
      accountLogin: "acme-inc",
    });
  return { owner, workspace, team, issue, connect };
}

function pullRequest(overrides: {
  action?: string;
  branch?: string;
  title?: string;
  number?: number;
  state?: "open" | "closed";
  merged?: boolean;
  installation?: number;
}) {
  return {
    action: overrides.action ?? "opened",
    installation: { id: overrides.installation ?? INSTALLATION },
    repository: { full_name: "acme-inc/app" },
    pull_request: {
      number: overrides.number ?? 7,
      title: overrides.title ?? "Fix login",
      html_url: `https://github.com/acme-inc/app/pull/${overrides.number ?? 7}`,
      state: overrides.state ?? "open",
      draft: false,
      merged: overrides.merged ?? false,
      merged_at: overrides.merged ? "2027-01-05T10:00:00Z" : null,
      head: { ref: overrides.branch ?? "eng-1-fix-login" },
      user: { login: "dev" },
    },
  };
}

describe("github helpers", () => {
  test("verifies webhook signatures", () => {
    const body = JSON.stringify({ hello: "world" });
    const good = `sha256=${createHmac("sha256", "hook-secret").update(body).digest("hex")}`;
    expect(verifyWebhookSignature("hook-secret", body, good)).toBe(true);
    expect(verifyWebhookSignature("hook-secret", `${body} `, good)).toBe(false);
    expect(verifyWebhookSignature("hook-secret", body, null)).toBe(false);
    expect(verifyWebhookSignature("hook-secret", body, "sha256=00")).toBe(
      false
    );
  });

  test("install state is signed and expires", () => {
    const now = new Date("2027-01-01T00:00:00Z");
    const token = createInstallState(
      SECRET,
      { workspaceId: "w1", userId: "u1" },
      now
    );
    expect(readInstallState(SECRET, token, now)?.workspaceId).toBe("w1");
    expect(readInstallState("other-secret", token, now)).toBeNull();
    const [body = "", signature = ""] = token.split(".");
    const forged = `${Buffer.from(JSON.stringify({ workspaceId: "w2", userId: "u1", exp: 9e15 })).toString("base64url")}.${signature}`;
    expect(readInstallState(SECRET, forged, now)).toBeNull();
    expect(body.length).toBeGreaterThan(0);
    const later = new Date(now.getTime() + 2 * 60 * 60 * 1000);
    expect(readInstallState(SECRET, token, later)).toBeNull();
  });

  test("finds identifiers in branch names and titles", () => {
    expect(identifiersIn("eng-142-fix-login")).toEqual(["ENG-142"]);
    expect(identifiersIn("dev/ENG-7_thing", "Fixes DES-3 and ENG-7")).toEqual([
      "ENG-7",
      "DES-3",
    ]);
    expect(identifiersIn("release-2027", "v1.2-3")).toEqual(["RELEASE-2027"]);
    expect(identifiersIn("main", "Bump deps")).toEqual([]);
  });
});

describe("connecting GitHub", () => {
  test("links an installation the admin's GitHub account can see", async () => {
    const { owner, workspace } = await setup();
    const state = createInstallState(SECRET, {
      workspaceId: workspace.id,
      userId: owner.id,
    });
    const result = await completeGitHubInstallation(db, {
      config,
      secret: SECRET,
      code: "oauth-code",
      signedInUserId: owner.id,
      installationId: INSTALLATION,
      state,
      fetch: fakeGitHub([INSTALLATION]),
    });
    expect(result.slug).toBe(workspace.slug);
    const status = await call(
      appRouter.integrations.github,
      { workspaceId: workspace.id },
      {
        context: {
          ...contextFor(owner),
          github: { ...config, stateSecret: SECRET },
        },
      }
    );
    expect(status.configured).toBe(true);
    expect(status.installUrl).toContain(
      "https://github.com/apps/track0-test/installations/new?state="
    );
    expect(status.installations.map((row) => row.accountLogin)).toEqual([
      "acme-inc",
    ]);
  });

  test("only the person who started connecting can finish", async () => {
    const { owner, workspace } = await setup();
    const state = createInstallState(SECRET, {
      workspaceId: workspace.id,
      userId: owner.id,
    });
    // The admin forwards their link to someone in another workspace, who
    // installs the app on their own GitHub organization.
    const victim = await createUser("Victim");
    await createWorkspace(victim.id);
    const githubCalls: string[] = [];
    const github = fakeGitHub([INSTALLATION]);
    const recordingGitHub = (url: string) => {
      githubCalls.push(url);
      return github(url);
    };
    // Signed in as someone else, or not signed in at all.
    await Promise.all(
      [victim.id, null].map((signedInUserId) =>
        expectORPCError(
          completeGitHubInstallation(db, {
            config,
            secret: SECRET,
            code: "oauth-code",
            signedInUserId,
            installationId: INSTALLATION,
            state,
            fetch: recordingGitHub,
          }),
          "BAD_REQUEST"
        )
      )
    );
    // Refused before the one-time code was spent, and nothing was linked.
    expect(githubCalls).toEqual([]);
    expect(await db.select().from(githubInstallation)).toEqual([]);
  });

  test("an installation another workspace connected stays with it", async () => {
    const first = await setup();
    await first.connect();
    const intruder = await createUser("Intruder");
    const other = await createWorkspace(intruder.id);
    const attempt = completeGitHubInstallation(db, {
      config,
      secret: SECRET,
      code: "oauth-code",
      signedInUserId: intruder.id,
      installationId: INSTALLATION,
      state: createInstallState(SECRET, {
        workspaceId: other.id,
        userId: intruder.id,
      }),
      fetch: fakeGitHub([INSTALLATION]),
    });
    expect(
      await attempt.then(
        () => null,
        (error: unknown) => error
      )
    ).toBeInstanceOf(ORPCError);
    const rows = await db
      .select({ workspaceId: githubInstallation.workspaceId })
      .from(githubInstallation);
    expect(rows).toEqual([{ workspaceId: first.workspace.id }]);

    // Connecting again from the workspace that owns it still works.
    const again = await completeGitHubInstallation(db, {
      config,
      secret: SECRET,
      code: "oauth-code",
      signedInUserId: first.owner.id,
      installationId: INSTALLATION,
      state: createInstallState(SECRET, {
        workspaceId: first.workspace.id,
        userId: first.owner.id,
      }),
      fetch: fakeGitHub([INSTALLATION]),
    });
    expect(again.workspaceId).toBe(first.workspace.id);
  });

  test("refuses installations the user can't see, and non-admins", async () => {
    const { owner, workspace } = await setup();
    await expectORPCError(
      completeGitHubInstallation(db, {
        config,
        secret: SECRET,
        code: "oauth-code",
        signedInUserId: owner.id,
        installationId: INSTALLATION,
        state: createInstallState(SECRET, {
          workspaceId: workspace.id,
          userId: owner.id,
        }),
        fetch: fakeGitHub([1]),
      }),
      "BAD_REQUEST"
    );

    const member = await createUser("Member");
    await addMember(workspace.id, member.id);
    await expectORPCError(
      completeGitHubInstallation(db, {
        config,
        secret: SECRET,
        code: "oauth-code",
        signedInUserId: member.id,
        installationId: INSTALLATION,
        state: createInstallState(SECRET, {
          workspaceId: workspace.id,
          userId: member.id,
        }),
        fetch: fakeGitHub([INSTALLATION]),
      }),
      "FORBIDDEN"
    );
    const memberView = await call(
      appRouter.integrations.github,
      { workspaceId: workspace.id },
      {
        context: {
          ...contextFor(member),
          github: { ...config, stateSecret: SECRET },
        },
      }
    );
    expect(memberView.installUrl).toBeNull();

    // A server without a GitHub App says so.
    const unconfigured = await call(
      appRouter.integrations.github,
      { workspaceId: workspace.id },
      { context: contextFor(owner) }
    );
    expect(unconfigured).toEqual({
      configured: false,
      installUrl: null,
      installations: [],
    });
  });
});

describe("pull request webhooks", () => {
  test("a branch named after an issue links its PR, and merging completes it", async () => {
    const { workspace, issue, connect } = await setup();
    await connect();
    const target = await issue("Fix login");
    const opened = await handleGitHubWebhook(
      db,
      "pull_request",
      pullRequest({})
    );
    expect(opened?.issueIds).toEqual([target.id]);
    const links = await listIssuePullRequests(db, workspace.id, target.id);
    expect(
      links.map((link) => [link.repository, link.number, link.state])
    ).toEqual([["acme-inc/app", 7, "open"]]);

    // Edits and pushes don't link twice.
    await handleGitHubWebhook(
      db,
      "pull_request",
      pullRequest({ action: "synchronize" })
    );
    await handleGitHubWebhook(
      db,
      "pull_request",
      pullRequest({ action: "closed", state: "closed", merged: true })
    );
    const done = await getIssueById(db, workspace.id, target.id);
    expect(done.stateName).toBe("Done");
    expect(done.completedAt).not.toBeNull();
    const [merged] = await listIssuePullRequests(db, workspace.id, target.id);
    expect(merged?.state).toBe("merged");
    const types = (await listIssueActivity(db, workspace.id, target.id)).map(
      (event) => event.type
    );
    expect(types).toEqual(["created", "pull_request_linked", "state_changed"]);
  });

  test("closing without merging leaves the issue open; unknown installations are ignored", async () => {
    const { workspace, issue, connect } = await setup();
    const target = await issue("Fix login");
    expect(
      await handleGitHubWebhook(db, "pull_request", pullRequest({}))
    ).toBeNull();
    await connect();
    await handleGitHubWebhook(
      db,
      "pull_request",
      pullRequest({ action: "closed", state: "closed", merged: false })
    );
    const after = await getIssueById(db, workspace.id, target.id);
    expect(after.completedAt).toBeNull();
    const [link] = await listIssuePullRequests(db, workspace.id, target.id);
    expect(link?.state).toBe("closed");

    // Uninstalling the app on GitHub forgets the connection.
    await handleGitHubWebhook(db, "installation", {
      action: "deleted",
      installation: { id: INSTALLATION },
    });
    expect(
      await handleGitHubWebhook(
        db,
        "pull_request",
        pullRequest({ number: 8, branch: "eng-1-again" })
      )
    ).toBeNull();
  });

  test("identifiers in the title link too, and other workspaces' issues never match", async () => {
    const { workspace, issue, connect } = await setup();
    await connect();
    const first = await issue("First");
    const second = await issue("Second");
    const stranger = await createUser("Stranger");
    const theirs = await createWorkspace(stranger.id, "Theirs");
    const theirTeam = await createTeam(db, {
      workspaceId: theirs.id,
      key: "ENG",
      name: "Their engineering",
    });
    const theirIssue = await createIssue(db, {
      workspaceId: theirs.id,
      teamId: theirTeam.id,
      actorId: stranger.id,
      title: "Theirs",
    });
    const result = await handleGitHubWebhook(
      db,
      "pull_request",
      pullRequest({
        branch: "feature/cleanup",
        title: "ENG-1 and ENG-2 cleanup",
      })
    );
    expect(new Set(result?.issueIds)).toEqual(new Set([first.id, second.id]));
    expect(
      await listIssuePullRequests(db, theirs.id, theirIssue.id)
    ).toHaveLength(0);
    expect(workspace.id).not.toBe(theirs.id);
  });
});
