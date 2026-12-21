import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { call, ORPCError } from "@orpc/server";

import { appRouter } from "../src/routers/index";
import { createComment } from "../src/services/comments";
import { createIssue, setIssueArchived } from "../src/services/issues";
import { searchIssues, toPrefixQuery } from "../src/services/search";
import { createTeam } from "../src/services/teams";
import {
  contextFor,
  createUser,
  createWorkspace,
  db,
  migrateFresh,
  truncateAll,
} from "./helpers";

beforeAll(migrateFresh);
beforeEach(truncateAll);

async function setup() {
  const owner = await createUser("Owner");
  const workspace = await createWorkspace(owner.id);
  const eng = await createTeam(db, {
    workspaceId: workspace.id,
    key: "ENG",
    name: "Engineering",
  });
  const des = await createTeam(db, {
    workspaceId: workspace.id,
    key: "DES",
    name: "Design",
  });
  const issue = (
    team: typeof eng,
    title: string,
    description: string | null = null
  ) =>
    createIssue(db, {
      workspaceId: workspace.id,
      teamId: team.id,
      actorId: owner.id,
      title,
      description,
    });
  return { owner, workspace, eng, des, issue };
}

const titles = (rows: { title: string }[]) => rows.map((row) => row.title);

describe("search", () => {
  test("builds a prefix query from letters and digits only", () => {
    expect(toPrefixQuery("Fix logi")).toBe("fix:* & logi:*");
    expect(toPrefixQuery("a & b | !c:* ('d')")).toBe("a:* & b:* & c:* & d:*");
    expect(toPrefixQuery("  ¿?  ")).toBeNull();
    expect(toPrefixQuery("café über")).toBe("café:* & über:*");
  });

  test("matches word prefixes in titles before descriptions", async () => {
    const { workspace, eng, issue } = await setup();
    await issue(eng, "Unrelated work", "Mentions the login page in passing");
    await issue(eng, "Fix login redirect");
    await issue(eng, "Billing export");
    const rows = await searchIssues(db, {
      workspaceId: workspace.id,
      query: "logi",
    });
    expect(titles(rows)).toEqual(["Fix login redirect", "Unrelated work"]);
    expect(rows[1]?.snippet).toContain("\u0002login\u0003");
  });

  test("finds an issue by identifier or number", async () => {
    const { workspace, eng, des, issue } = await setup();
    await issue(eng, "First");
    const second = await issue(eng, "Second");
    await issue(des, "Design one");
    const byId = await searchIssues(db, {
      workspaceId: workspace.id,
      query: second.identifier.toLowerCase(),
    });
    expect(byId[0]?.id).toBe(second.id);
    const byNumber = await searchIssues(db, {
      workspaceId: workspace.id,
      query: "1",
    });
    expect(new Set(titles(byNumber))).toEqual(new Set(["First", "Design one"]));
  });

  test("tolerates typos in titles and finds words in comments", async () => {
    const { owner, workspace, eng, issue } = await setup();
    await issue(eng, "Notification settings page");
    const quiet = await issue(eng, "Quiet title");
    await createComment(db, {
      workspaceId: workspace.id,
      issueId: quiet.id,
      authorId: owner.id,
      body: "This is about the websocket reconnect",
    });
    const typo = await searchIssues(db, {
      workspaceId: workspace.id,
      query: "notifcation setings",
    });
    expect(titles(typo)).toEqual(["Notification settings page"]);
    const fromComment = await searchIssues(db, {
      workspaceId: workspace.id,
      query: "websock",
    });
    expect(fromComment.map((row) => row.id)).toEqual([quiet.id]);
    expect(fromComment[0]?.inComments).toBe(true);
  });

  test("respects the team filter, archive and workspace", async () => {
    const { workspace, eng, des, issue } = await setup();
    await issue(eng, "Shared word alpha");
    const archived = await issue(des, "Shared word beta");
    await setIssueArchived(db, {
      workspaceId: workspace.id,
      actorId: archived.creatorId ?? "",
      issueId: archived.id,
      archived: true,
    });
    expect(
      titles(
        await searchIssues(db, { workspaceId: workspace.id, query: "shared" })
      )
    ).toEqual(["Shared word alpha"]);
    expect(
      await searchIssues(db, {
        workspaceId: workspace.id,
        query: "shared",
        teamId: des.id,
        includeArchived: true,
      })
    ).toHaveLength(1);

    const stranger = await createUser("Stranger");
    const theirs = await createWorkspace(stranger.id, "Theirs");
    const result = await call(
      appRouter.issues.search,
      { workspaceId: theirs.id, query: "shared" },
      { context: contextFor(stranger) }
    );
    expect(result).toHaveLength(0);
    const error = await call(
      appRouter.issues.search,
      { workspaceId: workspace.id, query: "shared" },
      { context: contextFor(stranger) }
    ).then(
      () => null,
      (caught: unknown) => caught
    );
    expect(error instanceof ORPCError ? error.code : null).toBe("NOT_FOUND");
  });
});
