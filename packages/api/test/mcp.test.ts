import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { call } from "@orpc/server";

import { handleMcpRequest, MCP_PATH } from "../src/mcp";
import { appRouter } from "../src/routers/index";
import { createIssue } from "../src/services/issues";
import { processIssueEvents } from "../src/services/notifications";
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

const ENDPOINT = `http://track0.test${MCP_PATH}`;

/** Sends MCP traffic straight to the handler, as the server would. */
function serve(input: string | URL, init?: RequestInit) {
  return handleMcpRequest(new Request(String(input), init), {
    db,
    publish: () => undefined,
  });
}

async function connect(secret: string) {
  const client = new Client({ name: "track0-test", version: "1.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(ENDPOINT), {
      fetch: serve,
      requestInit: { headers: { authorization: `Bearer ${secret}` } },
    })
  );
  return client;
}

/** A tool's JSON result, parsed. */
async function tool(
  client: Client,
  name: string,
  args: Record<string, unknown> = {}
) {
  const result = await client.callTool({ name, arguments: args });
  const [first] = Array.isArray(result.content) ? result.content : [];
  const text =
    first && typeof first === "object" && "text" in first
      ? String(first.text)
      : "";
  return { isError: result.isError === true, text, data: safeJson(text) };
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

async function setup() {
  const owner = await createUser("Ada Lovelace");
  const workspace = await createWorkspace(owner.id);
  const team = await createTeam(db, {
    workspaceId: workspace.id,
    key: "ENG",
    name: "Engineering",
  });
  const { secret } = await call(
    appRouter.apiKeys.create,
    { workspaceId: workspace.id, name: "MCP" },
    { context: contextFor(owner) }
  );
  return { owner, workspace, team, secret };
}

describe("MCP server", () => {
  test("refuses requests without an API key", async () => {
    const response = await serve(ENDPOINT, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "x", version: "1" },
        },
      }),
    });
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain("Bearer");
  });

  test("refuses a stream it would never send anything on", async () => {
    const response = await serve(ENDPOINT, {
      headers: { accept: "text/event-stream" },
    });
    expect(response.status).toBe(405);
  });

  test("lists its tools and says who the key acts as", async () => {
    const { secret } = await setup();
    const client = await connect(secret);
    const { tools } = await client.listTools();
    expect(tools.map((entry) => entry.name).sort()).toEqual([
      "add_comment",
      "create_issue",
      "get_issue",
      "list_issues",
      "list_notifications",
      "mark_notifications_read",
      "search_issues",
      "set_field",
      "update_issue",
      "whoami",
    ]);
    const me = await tool(client, "whoami");
    expect(me.data).toEqual(
      expect.objectContaining({
        you: expect.objectContaining({ name: "Ada Lovelace" }),
        teams: [
          expect.objectContaining({
            key: "ENG",
            states: expect.arrayContaining(["In Progress (started)"]),
          }),
        ],
      })
    );
    await client.close();
  });

  test("works on issues by identifier, state name and person", async () => {
    const { secret } = await setup();
    const client = await connect(secret);

    const created = await tool(client, "create_issue", {
      team: "eng",
      title: "Login redirect loop",
      priority: "high",
      assignee: "me",
    });
    expect(created.data).toEqual({
      identifier: "ENG-1",
      title: "Login redirect loop",
      state: "Backlog",
      priority: "high",
      assignee: "Ada Lovelace",
    });

    const mine = await tool(client, "list_issues", { assignee: "me" });
    expect(mine.data).toEqual([
      expect.objectContaining({ identifier: "ENG-1" }),
    ]);

    const moved = await tool(client, "update_issue", {
      identifier: "eng-1",
      state: "in progress",
      assignee: null,
    });
    expect(moved.data).toEqual(
      expect.objectContaining({ state: "In Progress", assignee: null })
    );

    await tool(client, "add_comment", {
      identifier: "ENG-1",
      body: "The `next` param is encoded twice.",
    });
    const full = await tool(client, "get_issue", { identifier: "ENG-1" });
    expect(full.data).toEqual(
      expect.objectContaining({
        identifier: "ENG-1",
        state: "In Progress",
        comments: [
          expect.objectContaining({
            author: "Ada Lovelace",
            body: "The `next` param is encoded twice.",
          }),
        ],
      })
    );

    const found = await tool(client, "search_issues", { query: "redirect" });
    expect(found.data).toEqual([
      expect.objectContaining({ identifier: "ENG-1" }),
    ]);
    await client.close();
  });

  test("reads and sets custom fields by name", async () => {
    const { owner, workspace, secret } = await setup();
    await call(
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
      { context: contextFor(owner) }
    );
    const client = await connect(secret);
    await tool(client, "create_issue", { team: "ENG", title: "Outage" });

    const before = await tool(client, "get_issue", { identifier: "ENG-1" });
    expect(before.data).toEqual(
      expect.objectContaining({ fields: { Severity: null } })
    );
    const set = await tool(client, "set_field", {
      identifier: "ENG-1",
      field: "severity",
      value: "high",
    });
    expect(set.data).toEqual({
      identifier: "ENG-1",
      field: "Severity",
      value: "High",
    });
    const after = await tool(client, "get_issue", { identifier: "ENG-1" });
    expect(after.data).toEqual(
      expect.objectContaining({ fields: { Severity: "High" } })
    );

    const unknown = await tool(client, "set_field", {
      identifier: "ENG-1",
      field: "Points",
      value: 3,
    });
    expect(unknown.isError).toBe(true);
    expect(unknown.text).toContain("Fields: Severity");
    const badOption = await tool(client, "set_field", {
      identifier: "ENG-1",
      field: "Severity",
      value: "Critical",
    });
    expect(badOption.text).toContain("Options: Low, High");
    await client.close();
  });

  test("explains mistakes instead of guessing", async () => {
    const { secret } = await setup();
    const client = await connect(secret);
    await tool(client, "create_issue", { team: "ENG", title: "Something" });

    const badState = await tool(client, "update_issue", {
      identifier: "ENG-1",
      state: "Shipped",
    });
    expect(badState.isError).toBe(true);
    expect(badState.text).toContain('No state "Shipped"');
    expect(badState.text).toContain("In Progress");

    const badTeam = await tool(client, "create_issue", {
      team: "OPS",
      title: "x",
    });
    expect(badTeam.isError).toBe(true);
    expect(badTeam.text).toContain('No team with the key "OPS"');

    const nobody = await tool(client, "update_issue", {
      identifier: "ENG-1",
      assignee: "Grace Hopper",
    });
    expect(nobody.isError).toBe(true);
    expect(nobody.text).toContain("Nobody called");
    await client.close();
  });

  test("an agent reads and clears its inbox", async () => {
    const { owner, workspace, team } = await setup();
    const agent = await call(
      appRouter.agents.create,
      { workspaceId: workspace.id, name: "Claude" },
      { context: contextFor(owner) }
    );
    const { secret } = await call(
      appRouter.agents.createKey,
      { workspaceId: workspace.id, agentId: agent.id, name: "MCP" },
      { context: contextFor(owner) }
    );
    await createIssue(db, {
      workspaceId: workspace.id,
      teamId: team.id,
      actorId: owner.id,
      title: "Triage the login bug",
      assigneeId: agent.id,
    });
    await processIssueEvents(db);

    const client = await connect(secret);
    const inbox = await tool(client, "list_notifications");
    expect(inbox.data).toEqual([
      expect.objectContaining({
        identifier: "ENG-1",
        summary: "Ada Lovelace assigned you",
        read: false,
      }),
    ]);
    await tool(client, "mark_notifications_read");
    expect((await tool(client, "list_notifications")).data).toEqual([]);
    await client.close();
  });

  test("a key only sees its own workspace", async () => {
    const { owner, secret } = await setup();
    const other = await createWorkspace(owner.id, "Other");
    const otherTeam = await createTeam(db, {
      workspaceId: other.id,
      key: "OPS",
      name: "Ops",
    });
    await createIssue(db, {
      workspaceId: other.id,
      teamId: otherTeam.id,
      actorId: owner.id,
      title: "Secret plans",
    });
    const client = await connect(secret);
    const lookup = await tool(client, "get_issue", { identifier: "OPS-1" });
    expect(lookup.isError).toBe(true);
    expect((await tool(client, "list_issues")).data).toEqual([]);
    await client.close();
  });
});
