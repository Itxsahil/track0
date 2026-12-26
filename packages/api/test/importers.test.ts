import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { call, ORPCError } from "@orpc/server";
import { comment, importJob, issue } from "@track0/db/schema/tracker";
import { eq } from "drizzle-orm";
import { z } from "zod";

import { appRouter } from "../src/routers/index";
import { adfToMarkdown } from "../src/services/importers/adf";
import {
  createImportJob,
  failStaleImports,
  runImport,
} from "../src/services/importers/core";
import { jiraIssues, normalizeJiraSite } from "../src/services/importers/jira";
import { linearIssues } from "../src/services/importers/linear";
import { listIssueActivity, listIssues } from "../src/services/issues";
import { listLabels } from "../src/services/labels";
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

async function setup() {
  const owner = await createUser("Owner");
  const teammate = await createUser("Teammate");
  const workspace = await createWorkspace(owner.id);
  await addMember(workspace.id, teammate.id);
  const team = await createTeam(db, {
    workspaceId: workspace.id,
    key: "ENG",
    name: "Engineering",
  });
  return { owner, teammate, workspace, team };
}

function linearNode(
  id: string,
  extra: Partial<Record<string, unknown>> = {}
): Record<string, unknown> {
  return {
    id,
    identifier: `LIN-${id}`,
    title: `Linear ${id}`,
    description: "Some **markdown**",
    priority: 2,
    estimate: 3,
    dueDate: null,
    url: `https://linear.app/acme/issue/LIN-${id}`,
    createdAt: "2026-01-01T10:00:00Z",
    startedAt: null,
    completedAt: null,
    canceledAt: null,
    state: { name: "Todo", type: "unstarted" },
    assignee: null,
    parent: null,
    labels: { nodes: [] },
    comments: { nodes: [] },
    ...extra,
  };
}

const nodeComments = z
  .object({ nodes: z.array(z.record(z.string(), z.unknown())) })
  .optional();
const fakeRequest = z.object({
  query: z.string(),
  variables: z.object({
    after: z.string().nullish(),
    issueIds: z.array(z.string()).optional(),
  }),
});

interface FakeComment {
  issueId: string;
  [key: string]: unknown;
}

/**
 * Answers Linear's two queries: pages of issues in order, and the comments
 * on a page of issues, a few at a time so paging is exercised. Issues are
 * served without their comments, as the real issues query asks for none.
 */
function fakeLinear(
  pages: Record<string, unknown>[][],
  options: { commentsPerPage?: number; queries?: string[] } = {}
) {
  let served = 0;
  const perPage = options.commentsPerPage ?? 2;
  const comments: FakeComment[] = pages.flat().flatMap((node) => {
    const list = nodeComments.parse(node.comments)?.nodes ?? [];
    return list.map((entry) => ({ ...entry, issueId: String(node.id) }));
  });
  return (_input: string, init?: RequestInit) => {
    const body = fakeRequest.parse(JSON.parse(String(init?.body)));
    options.queries?.push(body.query);
    if (body.query.includes("IssueComments")) {
      const wanted = comments.filter((entry) =>
        body.variables.issueIds?.includes(entry.issueId)
      );
      const offset = Number(body.variables.after ?? 0);
      const slice = wanted.slice(offset, offset + perPage);
      return Promise.resolve(
        Response.json({
          data: {
            comments: {
              pageInfo: {
                hasNextPage: offset + perPage < wanted.length,
                endCursor: String(offset + perPage),
              },
              nodes: slice.map(({ issueId, ...entry }) => ({
                ...entry,
                issue: { id: issueId },
              })),
            },
          },
        })
      );
    }
    const nodes = (pages[served] ?? []).map(
      ({ comments: _comments, ...node }) => node
    );
    served += 1;
    return Promise.resolve(
      Response.json({
        data: {
          teams: {
            nodes: [
              {
                issues: {
                  pageInfo: {
                    hasNextPage: served < pages.length,
                    endCursor: `cursor-${served}`,
                  },
                  nodes,
                },
              },
            ],
          },
        },
      })
    );
  };
}

async function importLinear(
  context: Awaited<ReturnType<typeof setup>>,
  pages: Record<string, unknown>[][]
) {
  const job = await createImportJob(db, {
    workspaceId: context.workspace.id,
    teamId: context.team.id,
    actorId: context.owner.id,
    source: "linear",
    sourceName: "LIN",
  });
  await runImport(db, {
    workspaceId: context.workspace.id,
    teamId: context.team.id,
    actorId: context.owner.id,
    source: "linear",
    jobId: job.id,
    pages: linearIssues({
      apiKey: "lin_api_test",
      teamKey: "LIN",
      fetch: fakeLinear(pages),
    }),
  });
  const [row] = await db
    .select()
    .from(importJob)
    .where(eq(importJob.id, job.id));
  return row;
}

describe("Linear import", () => {
  test("copies issues across pages with states, people, labels, parents and comments", async () => {
    const context = await setup();
    const job = await importLinear(context, [
      [
        linearNode("1", {
          title: "Parent work",
          state: { name: "In Progress", type: "started" },
          startedAt: "2026-01-02T00:00:00Z",
          assignee: { email: context.teammate.email.toUpperCase() },
          labels: { nodes: [{ name: "Bug" }, { name: "bug" }] },
        }),
        linearNode("2", {
          title: "Child work",
          parent: { id: "3-later" },
          comments: {
            nodes: [
              {
                body: "From a teammate",
                createdAt: "2026-01-03T00:00:00Z",
                user: { email: context.teammate.email, name: "Teammate" },
              },
              {
                body: "From an outsider",
                createdAt: "2026-01-04T00:00:00Z",
                user: { email: "gone@example.com", name: "Former Person" },
              },
            ],
          },
        }),
      ],
      [
        linearNode("3-later", {
          title: "Done thing",
          state: { name: "Shipped", type: "completed" },
          completedAt: "2026-02-01T00:00:00Z",
        }),
      ],
    ]);
    expect(job?.status).toBe("completed");
    expect(job?.importedCount).toBe(3);

    const issues = await listIssues(db, { workspaceId: context.workspace.id });
    const byTitle = new Map(issues.map((row) => [row.title, row]));
    const parentWork = byTitle.get("Parent work");
    expect(parentWork?.stateName).toBe("In Progress");
    expect(parentWork?.assigneeId).toBe(context.teammate.id);
    expect(parentWork?.priority).toBe(2);
    expect(parentWork?.identifier).toBe("ENG-1");
    expect(parentWork?.labelIds).toHaveLength(1);
    expect(parentWork?.startedAt?.toISOString()).toBe(
      "2026-01-02T00:00:00.000Z"
    );

    // "Shipped" isn't a state here, so it goes to the first completed one.
    const done = byTitle.get("Done thing");
    expect(done?.stateName).toBe("Done");
    expect(done?.completedAt?.toISOString()).toBe("2026-02-01T00:00:00.000Z");

    const child = byTitle.get("Child work");
    expect(child?.parentId).toBe(done?.id ?? "missing");

    const comments = await db
      .select({ body: comment.body, authorId: comment.authorId })
      .from(comment)
      .where(eq(comment.issueId, child?.id ?? ""));
    expect(comments).toContainEqual({
      body: "From a teammate",
      authorId: context.teammate.id,
    });
    expect(comments).toContainEqual({
      body: "*Former Person wrote:*\n\nFrom an outsider",
      authorId: null,
    });

    const labels = await listLabels(db, context.workspace.id, context.team.id);
    expect(labels.map((row) => row.name)).toEqual(["Bug"]);

    const history = await listIssueActivity(
      db,
      context.workspace.id,
      child?.id ?? ""
    );
    expect(history.map((event) => event.type)).toEqual(["imported"]);
    expect(history[0]?.data.identifier).toBe("LIN-2");
  });

  test("running again skips what's already there", async () => {
    const context = await setup();
    await importLinear(context, [[linearNode("1"), linearNode("2")]]);
    const second = await importLinear(context, [
      [linearNode("1"), linearNode("2"), linearNode("4")],
    ]);
    expect(second?.importedCount).toBe(1);
    expect(second?.skippedCount).toBe(2);
    expect(
      await listIssues(db, { workspaceId: context.workspace.id })
    ).toHaveLength(3);
  });

  test("asks Linear small queries: one team, no comments inside the issues query", async () => {
    const context = await setup();
    const queries: string[] = [];
    const thread = (count: number) => ({
      nodes: Array.from({ length: count }, (_, index) => ({
        body: `Comment ${index + 1}`,
        createdAt: `2026-01-0${index + 1}T00:00:00Z`,
        user: null,
      })),
    });
    const job = await createImportJob(db, {
      workspaceId: context.workspace.id,
      teamId: context.team.id,
      actorId: context.owner.id,
      source: "linear",
      sourceName: "LIN",
    });
    await runImport(db, {
      workspaceId: context.workspace.id,
      teamId: context.team.id,
      actorId: context.owner.id,
      source: "linear",
      jobId: job.id,
      pages: linearIssues({
        apiKey: "lin_api_test",
        teamKey: "LIN",
        fetch: fakeLinear(
          [
            [
              linearNode("a", { comments: thread(5) }),
              linearNode("b", { comments: thread(1) }),
            ],
          ],
          { commentsPerPage: 2, queries }
        ),
      }),
    });
    const issuesQuery =
      queries.find((query) => query.includes("TeamIssues")) ?? "";
    expect(issuesQuery).toContain("teams(first: 1,");
    expect(issuesQuery).not.toContain("comments");
    // Six comments, two a page: three comments queries for the one page.
    expect(
      queries.filter((query) => query.includes("IssueComments"))
    ).toHaveLength(3);
    const rows = await db
      .select({ body: comment.body, title: issue.title })
      .from(comment)
      .innerJoin(issue, eq(issue.id, comment.issueId))
      .orderBy(comment.createdAt);
    // No author in the workspace, so the importer credits "Someone".
    expect(
      rows
        .filter((row) => row.title === "Linear a")
        .map((row) => row.body.replace("*Someone wrote:*\n\n", ""))
    ).toEqual([
      "Comment 1",
      "Comment 2",
      "Comment 3",
      "Comment 4",
      "Comment 5",
    ]);
    expect(rows.filter((row) => row.title === "Linear b")).toHaveLength(1);
  });

  test("running again after a failure still sets parents", async () => {
    const context = await setup();
    const parent = linearNode("1");
    const child = linearNode("2", { parent: { id: "1" } });
    // The first run copies both, then fails on the next page before it
    // gets to parents.
    let calls = 0;
    const firstRun = fakeLinear([[parent, child], []]);
    const failing = await createImportJob(db, {
      workspaceId: context.workspace.id,
      teamId: context.team.id,
      actorId: context.owner.id,
      source: "linear",
      sourceName: "LIN",
    });
    await runImport(db, {
      workspaceId: context.workspace.id,
      teamId: context.team.id,
      actorId: context.owner.id,
      source: "linear",
      jobId: failing.id,
      pages: linearIssues({
        apiKey: "lin_api_test",
        teamKey: "LIN",
        fetch: (input, init) => {
          calls += 1;
          // The first page of issues and its comments go through; the
          // second page fails.
          if (calls > 2) {
            return Promise.resolve(
              Response.json({ errors: [{ message: "Rate limited" }] })
            );
          }
          return firstRun(input, init);
        },
      }),
    });
    const before = await listIssues(db, { workspaceId: context.workspace.id });
    expect(before.find((row) => row.title === "Linear 2")?.parentId).toBeNull();

    const rerun = await importLinear(context, [[parent, child]]);
    expect(rerun?.status).toBe("completed");
    expect(rerun?.skippedCount).toBe(2);
    const after = await listIssues(db, { workspaceId: context.workspace.id });
    const parentRow = after.find((row) => row.title === "Linear 1");
    expect(after.find((row) => row.title === "Linear 2")?.parentId).toBe(
      parentRow?.id ?? "missing"
    );
  });

  test("a wrong key or team is recorded on the job", async () => {
    const context = await setup();
    const job = await createImportJob(db, {
      workspaceId: context.workspace.id,
      teamId: context.team.id,
      actorId: context.owner.id,
      source: "linear",
      sourceName: "NOPE",
    });
    await runImport(db, {
      workspaceId: context.workspace.id,
      teamId: context.team.id,
      actorId: context.owner.id,
      source: "linear",
      jobId: job.id,
      pages: linearIssues({
        apiKey: "lin_api_test",
        teamKey: "NOPE",
        fetch: () =>
          Promise.resolve(Response.json({ data: { teams: { nodes: [] } } })),
      }),
    });
    const [row] = await db
      .select()
      .from(importJob)
      .where(eq(importJob.id, job.id));
    expect(row?.status).toBe("failed");
    expect(row?.error).toBe("Linear has no team with the key NOPE");
  });
});

describe("Jira import", () => {
  test("only Jira Cloud addresses are accepted", () => {
    expect(normalizeJiraSite("Acme.atlassian.net/")).toBe(
      "https://acme.atlassian.net"
    );
    expect(() => normalizeJiraSite("http://localhost:8080")).toThrow();
    expect(() =>
      normalizeJiraSite("https://evil.com/.atlassian.net")
    ).toThrow();
    expect(() => normalizeJiraSite("https://169.254.169.254")).toThrow();
  });

  test("ids from different Jira sites never collide", async () => {
    const idsFrom = async (site: string) => {
      const ids: (string | null)[] = [];
      const pages = jiraIssues({
        site,
        email: "me@example.com",
        apiToken: "token-123456",
        projectKey: "PROJ",
        fetch: () =>
          Promise.resolve(
            Response.json({
              isLast: true,
              issues: [
                {
                  id: "10001",
                  key: "PROJ-1",
                  fields: {
                    summary: "Same id",
                    description: null,
                    status: { name: "To Do", statusCategory: { key: "new" } },
                    priority: null,
                    assignee: null,
                    labels: [],
                    duedate: null,
                    created: "2026-01-01T09:00:00.000+0000",
                    resolutiondate: null,
                    parent: { id: "10000" },
                    comment: { comments: [] },
                  },
                },
              ],
            })
          ),
      });
      for await (const page of pages) {
        for (const item of page) {
          ids.push(item.externalId, item.parentExternalId);
        }
      }
      return ids;
    };
    expect(await idsFrom("acme.atlassian.net")).toEqual([
      "acme.atlassian.net:10001",
      "acme.atlassian.net:10000",
    ]);
    expect(await idsFrom("beta.atlassian.net")).toEqual([
      "beta.atlassian.net:10001",
      "beta.atlassian.net:10000",
    ]);
  });

  test("turns Atlassian Document Format into Markdown", () => {
    const doc = {
      type: "doc",
      version: 1,
      content: [
        {
          type: "heading",
          attrs: { level: 2 },
          content: [{ type: "text", text: "Steps" }],
        },
        {
          type: "paragraph",
          content: [
            { type: "text", text: "Open " },
            {
              type: "text",
              text: "settings",
              marks: [{ type: "link", attrs: { href: "https://x.test" } }],
            },
            { type: "text", text: " then ", marks: [] },
            { type: "text", text: "save", marks: [{ type: "strong" }] },
          ],
        },
        {
          type: "bulletList",
          content: [
            {
              type: "listItem",
              content: [
                { type: "paragraph", content: [{ type: "text", text: "one" }] },
              ],
            },
            {
              type: "listItem",
              content: [
                { type: "paragraph", content: [{ type: "text", text: "two" }] },
              ],
            },
          ],
        },
        {
          type: "codeBlock",
          attrs: { language: "ts" },
          content: [{ type: "text", text: "const a = 1;" }],
        },
      ],
    };
    expect(adfToMarkdown(doc)).toBe(
      "## Steps\n\nOpen [settings](https://x.test) then **save**\n\n- one\n- two\n\n```ts\nconst a = 1;\n```"
    );
    expect(adfToMarkdown(null)).toBeNull();
  });

  test("maps Jira statuses and priorities, across pages", async () => {
    const context = await setup();
    const issueNode = (
      id: string,
      status: string,
      category: string,
      priority: string
    ) => ({
      id,
      key: `PROJ-${id}`,
      fields: {
        summary: `Jira ${id}`,
        description: {
          type: "doc",
          content: [
            { type: "paragraph", content: [{ type: "text", text: "Body" }] },
          ],
        },
        status: { name: status, statusCategory: { key: category } },
        priority: { name: priority },
        assignee: { emailAddress: context.owner.email },
        labels: ["backend"],
        duedate: "2026-03-01",
        created: "2026-01-01T09:00:00.000+0000",
        resolutiondate:
          category === "done" ? "2026-01-05T09:00:00.000+0000" : null,
        parent: null,
        comment: { comments: [] },
      },
    });
    const pages = [
      {
        issues: [
          issueNode("1", "To Do", "new", "Highest"),
          issueNode("2", "In Progress", "indeterminate", "Medium"),
        ],
        nextPageToken: "next",
        isLast: false,
      },
      {
        issues: [
          issueNode("3", "Done", "done", "Low"),
          issueNode("4", "Won't Do", "done", "Lowest"),
        ],
        isLast: true,
      },
    ];
    let page = 0;
    const seenAuth: string[] = [];
    const job = await createImportJob(db, {
      workspaceId: context.workspace.id,
      teamId: context.team.id,
      actorId: context.owner.id,
      source: "jira",
      sourceName: "acme PROJ",
    });
    await runImport(db, {
      workspaceId: context.workspace.id,
      teamId: context.team.id,
      actorId: context.owner.id,
      source: "jira",
      jobId: job.id,
      pages: jiraIssues({
        site: "acme.atlassian.net",
        email: "me@example.com",
        apiToken: "token-123456",
        projectKey: "PROJ",
        fetch: (url, init) => {
          expect(url).toBe("https://acme.atlassian.net/rest/api/3/search/jql");
          seenAuth.push(new Headers(init?.headers).get("authorization") ?? "");
          const body = pages[page];
          page += 1;
          return Promise.resolve(Response.json(body));
        },
      }),
    });
    expect(seenAuth[0]).toBe(
      `Basic ${Buffer.from("me@example.com:token-123456").toString("base64")}`
    );
    const issues = await listIssues(db, { workspaceId: context.workspace.id });
    const byTitle = new Map(issues.map((row) => [row.title, row]));
    expect(byTitle.get("Jira 1")?.stateName).toBe("Todo");
    expect(byTitle.get("Jira 1")?.priority).toBe(1);
    expect(byTitle.get("Jira 2")?.stateName).toBe("In Progress");
    expect(byTitle.get("Jira 3")?.stateName).toBe("Done");
    expect(byTitle.get("Jira 4")?.stateCategory).toBe("canceled");
    expect(byTitle.get("Jira 3")?.description).toBe("Body");
    expect(byTitle.get("Jira 3")?.dueDate).toBe("2026-03-01");
    expect(byTitle.get("Jira 1")?.assigneeId).toBe(context.owner.id);
  });
});

describe("import jobs", () => {
  test("only admins can start one, and one at a time per source", async () => {
    const context = await setup();
    await expect(
      call(
        appRouter.imports.startLinear,
        {
          workspaceId: context.workspace.id,
          teamId: context.team.id,
          apiKey: "lin_api_0123456789",
          teamKey: "LIN",
        },
        { context: contextFor(context.teammate) }
      )
    ).rejects.toBeInstanceOf(ORPCError);

    await createImportJob(db, {
      workspaceId: context.workspace.id,
      teamId: context.team.id,
      actorId: context.owner.id,
      source: "jira",
      sourceName: "acme PROJ",
    });
    const error = await createImportJob(db, {
      workspaceId: context.workspace.id,
      teamId: context.team.id,
      actorId: context.owner.id,
      source: "jira",
      sourceName: "acme PROJ",
    }).then(
      () => null,
      (caught: unknown) => caught
    );
    expect(error instanceof ORPCError ? error.code : null).toBe("CONFLICT");

    // Two starts at the same moment: only one gets through.
    await failStaleImports(db, new Date(Date.now() + 60 * 60 * 1000));
    const startLinear = () =>
      createImportJob(db, {
        workspaceId: context.workspace.id,
        teamId: context.team.id,
        actorId: context.owner.id,
        source: "linear",
        sourceName: "LIN",
      }).then(
        () => "started",
        (caught: unknown) =>
          caught instanceof ORPCError ? caught.code : String(caught)
      );
    expect((await Promise.all([startLinear(), startLinear()])).sort()).toEqual([
      "CONFLICT",
      "started",
    ]);
    await failStaleImports(db, new Date(Date.now() + 60 * 60 * 1000));
    await db.delete(importJob).where(eq(importJob.source, "linear"));

    // A run that stopped making progress is marked failed.
    await failStaleImports(db, new Date(Date.now() + 60 * 60 * 1000));
    const jobs = await call(
      appRouter.imports.list,
      { workspaceId: context.workspace.id },
      { context: contextFor(context.owner) }
    );
    expect(jobs.map((job) => job.status)).toEqual(["failed"]);

    const badSite = await call(
      appRouter.imports.startJira,
      {
        workspaceId: context.workspace.id,
        teamId: context.team.id,
        site: "http://10.0.0.5",
        email: "me@example.com",
        apiToken: "token-123456",
        projectKey: "PROJ",
      },
      { context: contextFor(context.owner) }
    ).then(
      () => null,
      (caught: unknown) => caught
    );
    expect(badSite instanceof ORPCError ? badSite.code : null).toBe(
      "BAD_REQUEST"
    );
  });
});
