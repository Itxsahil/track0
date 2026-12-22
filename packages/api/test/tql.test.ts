import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { call, ORPCError } from "@orpc/server";
import { issue as issueTable } from "@track0/db/schema/tracker";
import { eq } from "drizzle-orm";

import { appRouter } from "../src/routers/index";
import { createIssue } from "../src/services/issues";
import { createLabel } from "../src/services/labels";
import { createTeam, listStates } from "../src/services/teams";
import { TqlError } from "../src/tql/errors";
import { parseQuery } from "../src/tql/parse";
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

const DAY = 24 * 60 * 60 * 1000;
const day = (offset: number) =>
  new Date(Date.now() + offset * DAY).toISOString().slice(0, 10);

describe("parsing", () => {
  test("terms, values, comparisons, NOT, OR and groups", () => {
    expect(
      parseQuery('assignee:me label:bug,"needs review" due:<+7d -state:Done')
    ).toMatchObject({
      kind: "and",
      items: [
        { kind: "term", key: "assignee", op: "=", values: ["me"] },
        { kind: "term", key: "label", values: ["bug", "needs review"] },
        { kind: "term", key: "due", op: "<", values: ["+7d"] },
        { kind: "not", item: { kind: "term", key: "state", values: ["Done"] } },
      ],
    });
    expect(
      parseQuery(
        '(team:ENG OR team:OPS) NOT "login fails" "Customer tier":gold'
      )
    ).toMatchObject({
      kind: "and",
      items: [
        { kind: "or", items: [{ key: "team" }, { key: "team" }] },
        { kind: "not", item: { key: null, values: ["login fails"] } },
        { key: "customer tier", values: ["gold"] },
      ],
    });
    expect(parseQuery("   ")).toBeNull();
    // A dash inside a word or value is just a character.
    expect(parseQuery("ENG-12 created:>-7d")).toMatchObject({
      items: [
        { key: null, values: ["ENG-12"] },
        { key: "created", op: ">", values: ["-7d"] },
      ],
    });
  });

  test("mistakes say what's wrong and where", () => {
    const mistakes: [string, string, number][] = [
      ['state:"In Progress', "quote is never closed", 6],
      ["(label:bug", "( is never closed", 0],
      ["label:bug)", ") without a matching (", 9],
      ["label:bug OR", "OR needs something after it", 10],
      [":bug", "needs a name before the colon", 0],
      ["label:", "needs a value", 0],
      ["due:<a,b", "takes one value", 0],
      ["()", "Empty parentheses", 0],
    ];
    for (const [query, message, start] of mistakes) {
      const error = (() => {
        try {
          parseQuery(query);
        } catch (caught) {
          return caught;
        }
      })();
      expect(error).toBeInstanceOf(TqlError);
      expect(error instanceof TqlError && error.message).toContain(message);
      expect(error instanceof TqlError && error.start).toBe(start);
    }
  });
});

/**
 * ENG-1 urgent bug for Bob, overdue, blocked by ENG-2, Gold tier.
 * ENG-2 feature, estimate 5, 8 points, unassigned. ENG-3 done.
 * OPS-1 high, Ada's, due in 10 days; OPS-2 its sub-issue.
 * SEC-1 in a private team only the owner sees.
 */
async function setup() {
  const ada = await createUser("Ada Lovelace");
  const workspace = await createWorkspace(ada.id);
  const bob = await createUser("Bob Kahn");
  await addMember(workspace.id, bob.id);
  const bobby = await createUser("Bobby Tables");
  await addMember(workspace.id, bobby.id);
  const W = { workspaceId: workspace.id };
  const as = {
    ada: { context: contextFor(ada) },
    bob: { context: contextFor(bob) },
  };
  const eng = await createTeam(db, { ...W, key: "ENG", name: "Engineering" });
  const ops = await createTeam(db, { ...W, key: "OPS", name: "Ops" });
  const sec = await createTeam(db, {
    ...W,
    key: "SEC",
    name: "Security",
    private: true,
    creatorId: ada.id,
  });
  const bug = await createLabel(db, { ...W, name: "Bug", color: "#ef4444" });
  const feature = await createLabel(db, {
    ...W,
    name: "Feature",
    color: "#22c55e",
  });
  const make = (teamId: string, title: string, extra = {}) =>
    createIssue(db, { ...W, teamId, actorId: ada.id, title, ...extra });

  const eng1 = await make(eng.id, "Checkout fails for EU customers", {
    priority: 1,
    assigneeId: bob.id,
  });
  const eng2 = await make(eng.id, "Speed up the search index", { priority: 3 });
  const eng3 = await make(eng.id, "Write the API docs");
  const ops1 = await make(ops.id, "Renew TLS certificates", {
    priority: 2,
    assigneeId: ada.id,
  });
  await make(ops.id, "Order the new certificates", { parentId: ops1.id });
  await make(sec.id, "Rotate the leaked deploy key", { priority: 1 });

  const done = (await listStates(db, workspace.id, eng.id)).find(
    (state) => state.name === "Done"
  );
  await Promise.all([
    call(
      appRouter.issues.update,
      { ...W, issueId: eng1.id, dueDate: day(-2) },
      as.ada
    ),
    call(
      appRouter.issues.update,
      { ...W, issueId: ops1.id, dueDate: day(10) },
      as.ada
    ),
    call(
      appRouter.issues.update,
      { ...W, issueId: eng3.id, stateId: done?.id },
      as.ada
    ),
    call(
      appRouter.issues.setLabels,
      { ...W, issueId: eng1.id, labelIds: [bug.id] },
      as.ada
    ),
    call(
      appRouter.issues.setLabels,
      { ...W, issueId: eng2.id, labelIds: [feature.id] },
      as.ada
    ),
    db
      .update(issueTable)
      .set({ estimate: 5 })
      .where(eq(issueTable.id, eng2.id)),
  ]);
  await call(
    appRouter.issues.addRelation,
    { ...W, issueId: eng2.id, relatedIssueId: eng1.id, kind: "blocks" },
    as.ada
  );
  const tier = await call(
    appRouter.fields.create,
    {
      ...W,
      name: "Customer tier",
      type: "select",
      options: [
        { name: "Gold", color: "#eab308" },
        { name: "Silver", color: "#94a3b8" },
      ],
    },
    as.ada
  );
  const points = await call(
    appRouter.fields.create,
    { ...W, name: "Points", type: "number" },
    as.ada
  );
  const gold = tier?.options.find((option) => option.name === "Gold");
  await call(
    appRouter.fields.setValue,
    { ...W, issueId: eng1.id, fieldId: tier?.id ?? "", value: gold?.id ?? "" },
    as.ada
  );
  await call(
    appRouter.fields.setValue,
    { ...W, issueId: eng2.id, fieldId: points?.id ?? "", value: 8 },
    as.ada
  );
  return { W, as, eng1 };
}

type Setup = Awaited<ReturnType<typeof setup>>;

async function identifiers(
  { W, as }: Setup,
  query: string,
  who: "ada" | "bob" = "ada"
) {
  const rows = await call(appRouter.issues.list, { ...W, query }, as[who]);
  return rows.map((row) => row.identifier).sort();
}

async function failure({ W, as }: Setup, query: string) {
  const error = await call(appRouter.issues.list, { ...W, query }, as.ada).then(
    () => null,
    (caught: unknown) => caught
  );
  expect(error).toBeInstanceOf(ORPCError);
  return error instanceof ORPCError
    ? { code: error.code, message: error.message, data: error.data }
    : null;
}

describe("filtering issues", () => {
  test("each filter", async () => {
    const world = await setup();
    const cases: [string, string[]][] = [
      ["team:ENG", ["ENG-1", "ENG-2", "ENG-3"]],
      ["team:ops,eng is:open", ["ENG-1", "ENG-2", "OPS-1", "OPS-2"]],
      ['state:"Done"', ["ENG-3"]],
      ["is:completed", ["ENG-3"]],
      ["assignee:me", ["OPS-1"]],
      ['assignee:"bob kahn"', ["ENG-1"]],
      ["assignee:none team:ENG", ["ENG-2", "ENG-3"]],
      ["label:bug", ["ENG-1"]],
      ["label:bug,feature", ["ENG-1", "ENG-2"]],
      ["label:none team:ENG", ["ENG-3"]],
      ["priority:urgent", ["ENG-1", "SEC-1"]],
      ["priority:urgent,high -team:SEC", ["ENG-1", "OPS-1"]],
      ["estimate:>=5", ["ENG-2"]],
      ["is:blocked", ["ENG-1"]],
      ["is:blocking", ["ENG-2"]],
      ["is:overdue", ["ENG-1"]],
      [`due:<${day(0)}`, ["ENG-1"]],
      ["due:<+30d due:>today", ["OPS-1"]],
      ["due:none team:OPS", ["OPS-2"]],
      ["created:>-1d team:ENG", ["ENG-1", "ENG-2", "ENG-3"]],
      ["created:<-1d", []],
      ["parent:OPS-1", ["OPS-2"]],
      ["parent:none team:OPS", ["OPS-1"]],
      ['"customer tier":gold', ["ENG-1"]],
      ['-"customer tier":gold team:ENG', ["ENG-2", "ENG-3"]],
      ["points:>7", ["ENG-2"]],
      ["points:none team:ENG", ["ENG-1", "ENG-3"]],
      ["certificates", ["OPS-1", "OPS-2"]],
      ['"search index"', ["ENG-2"]],
      ["ENG-2", ["ENG-2"]],
      ["title:checkout", ["ENG-1"]],
      ["(label:bug OR assignee:me) priority:urgent,high", ["ENG-1", "OPS-1"]],
      ["NOT team:ENG AND NOT team:SEC", ["OPS-1", "OPS-2"]],
    ];
    const results = await Promise.all(
      cases.map(async ([query]) => [query, await identifiers(world, query)])
    );
    expect(results).toEqual(cases);
  });

  test("sorting", async () => {
    const world = await setup();
    const rows = await call(
      appRouter.issues.list,
      { ...world.W, query: "-team:SEC sort:priority" },
      world.as.ada
    );
    expect(rows.map((row) => row.priority)).toEqual([1, 2, 3, 0, 0]);
    const titles = await call(
      appRouter.issues.list,
      { ...world.W, query: "team:ENG sort:-title" },
      world.as.ada
    );
    expect(titles.map((row) => row.identifier)).toEqual([
      "ENG-3",
      "ENG-2",
      "ENG-1",
    ]);
  });

  test("archived issues only when asked for", async () => {
    const world = await setup();
    await call(
      appRouter.issues.setArchived,
      { ...world.W, issueId: world.eng1.id, archived: true },
      world.as.ada
    );
    expect(await identifiers(world, "label:bug")).toEqual([]);
    expect(await identifiers(world, "is:archived")).toEqual(["ENG-1"]);
  });

  test("respects which teams the caller can see", async () => {
    const world = await setup();
    expect(await identifiers(world, "rotate", "ada")).toEqual(["SEC-1"]);
    expect(await identifiers(world, "rotate", "bob")).toEqual([]);
    expect(await identifiers(world, "priority:urgent", "bob")).toEqual([
      "ENG-1",
    ]);
    const error = await call(
      appRouter.issues.list,
      { ...world.W, query: "team:SEC" },
      world.as.bob
    ).then(
      () => null,
      (caught: unknown) => caught
    );
    expect(error instanceof ORPCError && error.message).toContain(
      'No team "SEC"'
    );
  });

  test("mistakes come back as BAD_REQUEST with a useful message", async () => {
    const world = await setup();
    const cases: [string, string][] = [
      ["label:bgu", 'No label "bgu". Did you mean "Bug"?'],
      ["assigne:me", 'Unknown filter "assigne". Did you mean "assignee"?'],
      ["assignee:bob", '"bob" could be Bob Kahn, Bobby Tables'],
      ["assignee:zed", 'Nobody called "zed"'],
      ["state:Doen", 'Did you mean "Done"?'],
      ["priority:>high", "priority takes names"],
      ["priority:urgnt", 'Did you mean "urgent"?'],
      ["is:blcked", 'Did you mean "blocked"?'],
      ["created:-7d", "created:>-7d"],
      ["due:soon", "takes a date"],
      ["estimate:lots", "takes a number"],
      ['"customer tier":bronze', "Options: Gold, Silver"],
      ["sort:size", "sort: takes priority"],
      ["label:bug OR sort:due", "sort: goes at the top level"],
      ["-sort:due", "sort: can't be negated"],
      ["parent:yesterday", "parent: takes an identifier"],
    ];
    const results = await Promise.all(
      cases.map(([query]) => failure(world, query))
    );
    for (const [index, [query, message]] of cases.entries()) {
      expect({ query, code: results[index]?.code }).toEqual({
        query,
        code: "BAD_REQUEST",
      });
      expect(results[index]?.message).toContain(message);
    }
    // The position of the mistake comes along for the UI.
    expect((await failure(world, "team:ENG label:bgu"))?.data).toEqual({
      start: 9,
      end: 18,
    });
  });

  test("bare words also search comments", async () => {
    const world = await setup();
    await call(
      appRouter.comments.create,
      {
        ...world.W,
        issueId: world.eng1.id,
        body: "The payment provider rejects SEPA transfers since Friday.",
      },
      world.as.ada
    );
    expect(await identifiers(world, "sepa")).toEqual(["ENG-1"]);
    expect(await identifiers(world, "sepa transfers")).toEqual(["ENG-1"]);
    expect(await identifiers(world, "-sepa team:ENG")).toEqual([
      "ENG-2",
      "ENG-3",
    ]);
  });

  test("the vocabulary for suggestions only has what the caller can see", async () => {
    const world = await setup();
    const vocabulary = await call(
      appRouter.issues.queryVocabulary,
      world.W,
      world.as.bob
    );
    expect(vocabulary.teams.map((team) => team.key).sort()).toEqual([
      "ENG",
      "OPS",
    ]);
    expect(vocabulary.labels).toEqual(["Bug", "Feature"]);
    expect(vocabulary.people).toEqual([
      "Ada Lovelace",
      "Bob Kahn",
      "Bobby Tables",
    ]);
    expect(vocabulary.states).toContain("In Progress");
    expect(vocabulary.fields).toContainEqual({
      name: "Customer tier",
      type: "select",
      options: ["Gold", "Silver"],
    });
    // Nothing in it is an email address.
    expect(JSON.stringify(vocabulary)).not.toContain("@");
    const owner = await call(
      appRouter.issues.queryVocabulary,
      world.W,
      world.as.ada
    );
    expect(owner.teams.map((team) => team.key)).toContain("SEC");
  });

  test("saved views keep the query", async () => {
    const world = await setup();
    const view = await call(
      appRouter.views.create,
      {
        ...world.W,
        name: "My urgent bugs",
        query: new URLSearchParams({
          q: "label:bug priority:urgent",
          view: "board",
          junk: "1",
        }).toString(),
      },
      world.as.ada
    );
    expect(new URLSearchParams(view.query).get("q")).toBe(
      "label:bug priority:urgent"
    );
    expect(new URLSearchParams(view.query).has("junk")).toBe(false);
  });
});
