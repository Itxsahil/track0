import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { call, ORPCError } from "@orpc/server";

import { appRouter } from "../src/routers/index";
import { createIssue, listIssueActivity } from "../src/services/issues";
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

async function errorOf(promise: Promise<unknown>) {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught
  );
  return error instanceof ORPCError
    ? { code: error.code, message: error.message }
    : null;
}

async function setup() {
  const owner = await createUser("Owner");
  const workspace = await createWorkspace(owner.id);
  const eng = await createTeam(db, {
    workspaceId: workspace.id,
    key: "ENG",
    name: "Engineering",
  });
  const ops = await createTeam(db, {
    workspaceId: workspace.id,
    key: "OPS",
    name: "Ops",
  });
  const asOwner = { context: contextFor(owner) };
  const issue = await createIssue(db, {
    workspaceId: workspace.id,
    teamId: eng.id,
    actorId: owner.id,
    title: "Login redirect loop",
  });
  const severity = await call(
    appRouter.fields.create,
    {
      workspaceId: workspace.id,
      name: "Severity",
      type: "select",
      options: [
        { name: "Low", color: "#22c55e" },
        { name: "High", color: "#ef4444" },
      ],
    },
    asOwner
  );
  if (!severity) {
    throw new Error("Field not created");
  }
  const setValue = (fieldId: string, value: string | number | boolean | null) =>
    call(
      appRouter.fields.setValue,
      { workspaceId: workspace.id, issueId: issue.id, fieldId, value },
      asOwner
    );
  const create = async (
    name: string,
    type: "text" | "number" | "date" | "checkbox" | "url",
    teamId?: string
  ) => {
    const created = await call(
      appRouter.fields.create,
      { workspaceId: workspace.id, name, type, teamId },
      asOwner
    );
    if (!created) {
      throw new Error("Field not created");
    }
    return created;
  };
  return {
    owner,
    workspace,
    eng,
    ops,
    asOwner,
    issue,
    severity,
    setValue,
    create,
  };
}

describe("custom fields", () => {
  test("each type checks and stores its value", async () => {
    const { workspace, issue, asOwner, severity, setValue, create } =
      await setup();
    const customer = await create("Customer", "text");
    const points = await create("Points", "number");
    const deadline = await create("Deadline", "date");
    const blocker = await create("Release blocker", "checkbox");
    const sentry = await create("Sentry link", "url");

    await setValue(customer.id, "  Acme Corp ");
    await setValue(points.id, "5");
    await setValue(deadline.id, "2027-01-15");
    await setValue(blocker.id, true);
    await setValue(sentry.id, "https://sentry.io/issues/42");
    // Select takes an option's name as well as its id.
    await setValue(severity.id, "high");

    const values = await call(
      appRouter.fields.values,
      { workspaceId: workspace.id, issueId: issue.id },
      asOwner
    );
    const byField = new Map(values.map((row) => [row.fieldId, row.value]));
    const high = severity.options.find((option) => option.name === "High");
    expect(byField.get(customer.id)).toBe("Acme Corp");
    expect(byField.get(points.id)).toBe(5);
    expect(byField.get(deadline.id)).toBe("2027-01-15");
    expect(byField.get(blocker.id)).toBe(true);
    expect(byField.get(sentry.id)).toBe("https://sentry.io/issues/42");
    expect(byField.get(severity.id)).toBe(high?.id);

    // The issue page gets the same values with the issue itself.
    const page = await call(
      appRouter.issues.get,
      { workspaceId: workspace.id, identifier: issue.identifier },
      asOwner
    );
    expect(
      new Map(page.fieldValues.map((row) => [row.fieldId, row.value]))
    ).toEqual(byField);

    const badValues = [
      [points.id, "lots"],
      [deadline.id, "2027-02-30"],
      [blocker.id, "maybe"],
      [sentry.id, "javascript:alert(1)"],
      [severity.id, "Critical"],
    ] as const;
    const codes = await Promise.all(
      badValues.map(
        async ([fieldId, bad]) => (await errorOf(setValue(fieldId, bad)))?.code
      )
    );
    expect(codes).toEqual(badValues.map(() => "BAD_REQUEST"));
  });

  test("changes are recorded with readable names, and null clears", async () => {
    const { workspace, issue, severity, setValue } = await setup();
    await setValue(severity.id, "Low");
    await setValue(severity.id, "High");
    const unchanged = await setValue(severity.id, "High");
    expect(unchanged.changed).toBe(false);
    await setValue(severity.id, null);

    const events = (await listIssueActivity(db, workspace.id, issue.id)).filter(
      (event) => event.type === "field_changed"
    );
    expect(
      events.map((event) => [event.data.fromLabel, event.data.toLabel])
    ).toEqual([
      [null, "Low"],
      ["Low", "High"],
      ["High", null],
    ]);
    expect(events[0]?.data.fieldName).toBe("Severity");
  });

  test("team fields apply only to their team's issues", async () => {
    const { owner, workspace, ops, asOwner, issue, create } = await setup();
    const runbook = await create("Runbook", "url", ops.id);
    const refused = await errorOf(
      call(
        appRouter.fields.setValue,
        {
          workspaceId: workspace.id,
          issueId: issue.id,
          fieldId: runbook.id,
          value: "https://example.com/runbook",
        },
        asOwner
      )
    );
    expect(refused?.message).toContain("doesn't apply to this issue's team");

    const forEng = await call(
      appRouter.fields.list,
      { workspaceId: workspace.id, teamId: issue.teamId },
      { context: contextFor(owner) }
    );
    expect(forEng.map((field) => field.name)).toEqual(["Severity"]);
    const forOps = await call(
      appRouter.fields.list,
      { workspaceId: workspace.id, teamId: ops.id },
      { context: contextFor(owner) }
    );
    expect(forOps.map((field) => field.name)).toEqual(["Severity", "Runbook"]);
  });

  test("removing an option clears it from issues; renaming keeps values", async () => {
    const { workspace, issue, asOwner, severity, setValue } = await setup();
    await setValue(severity.id, "High");
    const [low, high] = severity.options;
    await call(
      appRouter.fields.update,
      {
        workspaceId: workspace.id,
        fieldId: severity.id,
        options: [
          { id: low?.id, name: "Minor", color: "#22c55e" },
          { id: high?.id, name: "Major", color: "#ef4444" },
        ],
      },
      asOwner
    );
    let values = await call(
      appRouter.fields.values,
      { workspaceId: workspace.id, issueId: issue.id },
      asOwner
    );
    expect(values[0]?.value).toBe(high?.id);

    await call(
      appRouter.fields.update,
      {
        workspaceId: workspace.id,
        fieldId: severity.id,
        options: [{ id: low?.id, name: "Minor", color: "#22c55e" }],
      },
      asOwner
    );
    values = await call(
      appRouter.fields.values,
      { workspaceId: workspace.id, issueId: issue.id },
      asOwner
    );
    expect(values).toEqual([]);
  });

  test("names are unique per scope, and only admins manage fields", async () => {
    const { workspace, asOwner, severity } = await setup();
    const duplicate = await errorOf(
      call(
        appRouter.fields.create,
        { workspaceId: workspace.id, name: "Severity", type: "text" },
        asOwner
      )
    );
    expect(duplicate?.message).toContain('already a field called "Severity"');

    const member = await createUser("Member");
    await addMember(workspace.id, member.id);
    const asMember = { context: contextFor(member) };
    expect(
      (
        await errorOf(
          call(
            appRouter.fields.create,
            { workspaceId: workspace.id, name: "Mine", type: "text" },
            asMember
          )
        )
      )?.code
    ).toBe("FORBIDDEN");
    expect(
      (
        await errorOf(
          call(
            appRouter.fields.delete,
            { workspaceId: workspace.id, fieldId: severity.id },
            asMember
          )
        )
      )?.code
    ).toBe("FORBIDDEN");
  });

  test("deleting a field deletes its values", async () => {
    const { workspace, issue, asOwner, severity, setValue } = await setup();
    await setValue(severity.id, "Low");
    await call(
      appRouter.fields.delete,
      { workspaceId: workspace.id, fieldId: severity.id },
      asOwner
    );
    const values = await call(
      appRouter.fields.values,
      { workspaceId: workspace.id, issueId: issue.id },
      asOwner
    );
    expect(values).toEqual([]);
  });
});
